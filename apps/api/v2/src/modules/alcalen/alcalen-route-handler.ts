import { randomUUID } from "node:crypto";
import type { z } from "zod";
import type { AlcalenRole, AuthenticatedActor, GuardDecision } from "./alcalen-auth";
import { runtimeEnv } from "./alcalen-env";
import { initialAlcalenStatus } from "./alcalen-feature-status";
import type {
  AlcalenStateModelDelegate,
  AlcalenStateRow,
  AlcalenUsageLedgerDelegate,
} from "./alcalen-prisma-types";
import {
  type CloudEventEnvelope,
  computeAuditChecksum,
  createCloudEvent,
  createSseReadableStream,
  type DagEdge,
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
  validateAcyclicDag,
} from "./alcalen-resilience";

class AlcalenDomainInvariantError extends Error {
  constructor(
    readonly status: 400 | 403 | 409 | 422 | 503,
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "AlcalenDomainInvariantError";
  }
}

interface LivePrismaStateRepository {
  readonly featureId: string;
  createOrDeduplicate(params: {
    tenantId: string;
    idempotencyKey: string;
    status: string;
    payload: Record<string, unknown>;
    prepare?: () => Promise<Record<string, unknown>>;
  }): Promise<{ record: AlcalenStateRow; deduplicated: boolean }>;
  listActive(tenantId: string, status?: string): Promise<AlcalenStateRow[]>;
  findActiveById(tenantId: string, id: string): Promise<AlcalenStateRow | null>;
  updateWithOptimisticLock(params: {
    tenantId: string;
    id: string;
    expectedVersion: number;
    status?: string;
    payload: Record<string, unknown>;
  }): Promise<
    { updated: true; record: AlcalenStateRow } | { updated: false; reason: "NOT_FOUND" | "VERSION_CONFLICT" }
  >;
  softDelete(tenantId: string, id: string, expectedVersion?: number): Promise<boolean>;
  recordImmutableUsage(params: {
    tenantId: string;
    operation: string;
    unitsConsumed: number;
    latencyMs: number;
  }): Promise<void>;
}

type ReserveCreate = (tenantId: string, key: string, checksum: string) => Promise<boolean>;

function parsePayload(raw: string): Record<string, unknown> {
  const value: unknown = JSON.parse(raw);
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid persisted payload");
  return value as Record<string, unknown>;
}

class PrismaAlcalenStateRepository implements LivePrismaStateRepository {
  constructor(
    readonly featureId: string,
    private readonly model: AlcalenStateModelDelegate,
    private readonly usageLedger: AlcalenUsageLedgerDelegate
  ) {}

  async createOrDeduplicate(params: {
    tenantId: string;
    idempotencyKey: string;
    status: string;
    payload: Record<string, unknown>;
    prepare?: () => Promise<Record<string, unknown>>;
  }): Promise<{ record: AlcalenStateRow; deduplicated: boolean }> {
    const existing = await this.model.findUnique({
      where: {
        tenantId_idempotencyKey: {
          tenantId: params.tenantId,
          idempotencyKey: params.idempotencyKey,
        },
      },
    });
    if (existing && existing.deletedAt === null) {
      return { record: existing, deduplicated: true };
    }

    if (existing)
      throw new AlcalenDomainInvariantError(409, "IDEMPOTENCY_CONFLICT", "Use a fresh key after deletion");
    // Resolve live resources only after reserving the receipt and ruling out a replay.
    const payloadJson = JSON.stringify(params.prepare ? await params.prepare() : params.payload);
    const id = randomUUID();
    const nextVersion = 1;
    const auditChecksum = computeAuditChecksum({
      featureId: this.featureId,
      tenantId: params.tenantId,
      idempotencyKey: params.idempotencyKey,
      status: params.status,
      version: nextVersion,
      payloadJson,
    });

    const record = await this.model.upsert({
      where: {
        tenantId_idempotencyKey: {
          tenantId: params.tenantId,
          idempotencyKey: params.idempotencyKey,
        },
      },
      create: {
        id,
        tenantId: params.tenantId,
        idempotencyKey: params.idempotencyKey,
        status: params.status,
        version: 1,
        payloadJson,
        auditChecksum,
      },
      update: {},
    });
    return { record, deduplicated: false };
  }

  async listActive(tenantId: string, status?: string): Promise<AlcalenStateRow[]> {
    return this.model.findMany({
      where: { tenantId, ...(status ? { status } : {}), deletedAt: null },
      orderBy: { updatedAt: "desc" },
      take: 100,
    });
  }

  async findActiveById(tenantId: string, id: string): Promise<AlcalenStateRow | null> {
    return this.model.findFirst({ where: { id, tenantId, deletedAt: null } });
  }

  async updateWithOptimisticLock(params: {
    tenantId: string;
    id: string;
    expectedVersion: number;
    status?: string;
    payload: Record<string, unknown>;
  }): Promise<
    { updated: true; record: AlcalenStateRow } | { updated: false; reason: "NOT_FOUND" | "VERSION_CONFLICT" }
  > {
    const existing = await this.model.findFirst({
      where: { id: params.id, tenantId: params.tenantId, deletedAt: null },
    });
    if (!existing) return { updated: false, reason: "NOT_FOUND" };
    if (existing.version !== params.expectedVersion) return { updated: false, reason: "VERSION_CONFLICT" };

    const nextVersion = existing.version + 1;
    const nextStatus = params.status ?? existing.status;
    const existingPayload = parsePayload(existing.payloadJson);
    const mergedPayload: Record<string, unknown> = { ...existingPayload, ...params.payload };
    const payloadJson = JSON.stringify(mergedPayload);
    const auditChecksum = computeAuditChecksum({
      featureId: this.featureId,
      tenantId: params.tenantId,
      idempotencyKey: existing.idempotencyKey,
      status: nextStatus,
      version: nextVersion,
      payloadJson,
    });

    const result = await this.model.updateMany({
      where: { id: params.id, tenantId: params.tenantId, version: params.expectedVersion, deletedAt: null },
      data: { status: nextStatus, version: nextVersion, payloadJson, auditChecksum },
    });
    if (result.count === 0) return { updated: false, reason: "VERSION_CONFLICT" };

    const updated = await this.model.findFirst({
      where: { id: params.id, tenantId: params.tenantId, deletedAt: null },
    });
    return updated ? { updated: true, record: updated } : { updated: false, reason: "NOT_FOUND" };
  }

  async softDelete(tenantId: string, id: string, expectedVersion?: number): Promise<boolean> {
    const existing = await this.findActiveById(tenantId, id);
    if (!existing) return false;
    if (expectedVersion !== undefined && existing.version !== expectedVersion) {
      throw new AlcalenDomainInvariantError(409, "VERSION_CONFLICT", "Optimistic locking version mismatch");
    }
    const version = existing.version + 1;
    const status = "DELETED";
    const auditChecksum = computeAuditChecksum({
      featureId: this.featureId,
      tenantId,
      idempotencyKey: existing.idempotencyKey,
      status,
      version,
      payloadJson: existing.payloadJson,
    });
    const res = await this.model.updateMany({
      where: { id, tenantId, version: existing.version, deletedAt: null },
      data: { deletedAt: new Date(), status, version, auditChecksum },
    });
    if (!res.count)
      throw new AlcalenDomainInvariantError(409, "VERSION_CONFLICT", "Record changed during deletion");
    return res.count > 0;
  }

  async recordImmutableUsage(params: {
    tenantId: string;
    operation: string;
    unitsConsumed: number;
    latencyMs: number;
  }): Promise<void> {
    const id = randomUUID();
    const checksum = computeAuditChecksum({
      id,
      tenantId: params.tenantId,
      featureId: this.featureId,
      operation: params.operation,
      unitsConsumed: params.unitsConsumed,
    });
    await this.usageLedger.create({
      data: {
        id,
        tenantId: params.tenantId,
        featureId: this.featureId,
        operation: params.operation,
        unitsConsumed: params.unitsConsumed,
        latencyMs: params.latencyMs,
        checksum,
      },
    });
  }
}

interface AlcalenRouteRuntimeConfig<
  TCreate extends Record<string, unknown>,
  TUpdate extends Record<string, unknown>,
> {
  featureId: string;
  eventType: string;
  routePath: string;
  repository: LivePrismaStateRepository;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  createSchema: z.ZodType<TCreate, z.ZodTypeDef, unknown>;
  updateSchema: z.ZodType<TUpdate, z.ZodTypeDef, unknown>;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
  extractDag?: (input: TCreate) => { nodes: string[]; edges: DagEdge[] } | null;
  prepareCreate?: (
    input: TCreate,
    actor: AuthenticatedActor,
    payload: Record<string, unknown>
  ) => Promise<Record<string, unknown>>;
  computeDomainPayload?: (
    input: TCreate,
    actor: AuthenticatedActor,
    degraded: boolean
  ) => Record<string, unknown>;
}

const NO_STORE_JSON_HEADERS: Record<string, string> = {
  "Content-Type": "application/json",
  "Cache-Control": "no-store",
  Pragma: "no-cache",
};

function headersToRecord(headers: Headers): Record<string, string | undefined> {
  const result: Record<string, string | undefined> = {};
  headers.forEach((value, key) => {
    result[key.toLowerCase()] = value;
  });
  return result;
}

function resolveCorrelationId(headers: Record<string, string | undefined>): string {
  const incoming = headers["x-correlation-id"];
  if (incoming && /^[a-zA-Z0-9_.:-]{1,128}$/.test(incoming)) {
    return incoming.trim();
  }
  return randomUUID();
}

function jsonResponse(
  body: unknown,
  status: number,
  correlationId: string,
  extraHeaders?: Record<string, string>
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...NO_STORE_JSON_HEADERS, "X-Correlation-Id": correlationId, ...extraHeaders },
  });
}

function ses2ErrorResponse(params: {
  status: number;
  code: string;
  message: string;
  retryable: boolean;
  degradedFallbackUsed: boolean;
  correlationId: string;
  extra?: Record<string, unknown>;
  extraHeaders?: Record<string, string>;
}): Response {
  return jsonResponse(
    {
      error: {
        code: params.code,
        message: params.message,
        retryable: params.retryable,
        degraded_fallback_used: params.degradedFallbackUsed,
        correlation_id: params.correlationId,
        ...params.extra,
      },
    },
    params.status,
    params.correlationId,
    params.extraHeaders
  );
}

function unavailable(request: Request): Response {
  return ses2ErrorResponse({
    status: 503,
    code: "OWN18_PROVIDER_UNAVAILABLE",
    message: "Persistence layer unavailable",
    retryable: true,
    degradedFallbackUsed: false,
    correlationId: resolveCorrelationId(headersToRecord(request.headers)),
  });
}

async function readBody(request: Request): Promise<unknown> {
  const limit = 1024 * 1024;
  const reader = request.body?.getReader();
  if (!reader) throw new Error("Missing request body");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let text = "";
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    size += chunk.value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw new Error("Request body too large");
    }
    text += decoder.decode(chunk.value, { stream: true });
  }
  return JSON.parse(text + decoder.decode());
}

function reject(status: number, code: string, message: string, correlationId: string) {
  return ses2ErrorResponse({
    status,
    code,
    message,
    correlationId,
    retryable: false,
    degradedFallbackUsed: false,
  });
}

async function parseTenantBody(request: Request, tenantId: string, correlationId: string) {
  let rawBody: unknown;
  try {
    rawBody = await readBody(request);
  } catch {
    return ses2ErrorResponse({
      status: 400,
      code: "INVALID_JSON",
      message: "Request body must be valid JSON",
      retryable: false,
      degradedFallbackUsed: false,
      correlationId,
    });
  }

  if (rawBody && typeof rawBody === "object" && "tenantId" in rawBody && rawBody.tenantId !== tenantId) {
    return reject(403, "TENANT_MISMATCH", "Requested tenant differs from principal", correlationId);
  }
  return rawBody;
}

function rateLimit(limiter: TenantTokenBucketLimiter, tenantId: string, correlationId: string) {
  const rate = limiter.consume(tenantId);
  if (!rate.allowed) {
    return ses2ErrorResponse({
      status: 429,
      code: "RATE_LIMITED",
      message: "Per-tenant rate limit exceeded",
      retryable: true,
      degradedFallbackUsed: false,
      correlationId,
      extraHeaders: { "Retry-After": String(rate.retryAfterSeconds) },
    });
  }
  return null;
}

async function handleAlcalenGet<
  TCreate extends Record<string, unknown>,
  TUpdate extends Record<string, unknown>,
>(
  request: Request,
  config: AlcalenRouteRuntimeConfig<TCreate, TUpdate>,
  circuit: TenantCircuitBreaker,
  limiter: TenantTokenBucketLimiter
): Promise<Response> {
  const startMs = performance.now();
  const headers = headersToRecord(request.headers);
  const correlationId = resolveCorrelationId(headers);
  const url = new URL(request.url);
  const auth = await config.resolveAuth({
    headers,
    requestedTenantId: url.searchParams.get("tenantId") ?? undefined,
    requiredRoles: ["admin", "operator", "member", "auditor", "service"],
  });
  if (!auth.ok) return reject(auth.status, auth.body.error.code, auth.body.error.message, correlationId);

  const limited = rateLimit(limiter, auth.actor.tenantId, correlationId);
  if (limited) return limited;

  const streamRequested =
    url.searchParams.get("stream") === "sse" || (headers.accept ?? "").includes("text/event-stream");
  const id = url.searchParams.get("id");
  const degraded = circuit.isOpen(auth.actor.tenantId);

  try {
    if (id) {
      const record = await config.repository.findActiveById(auth.actor.tenantId, id);
      if (!record) {
        return ses2ErrorResponse({
          status: 404,
          code: "NOT_FOUND",
          message: "Record not found",
          retryable: false,
          degradedFallbackUsed: degraded,
          correlationId,
        });
      }
      return jsonResponse(
        { data: record, degraded, latencyMs: Number((performance.now() - startMs).toFixed(3)) },
        200,
        correlationId
      );
    }

    const records = await config.repository.listActive(
      auth.actor.tenantId,
      url.searchParams.get("status") ?? undefined
    );
    const latencyMs = Number((performance.now() - startMs).toFixed(3));
    if (streamRequested) {
      const stream = createSseReadableStream([
        {
          event: "progress",
          id: randomUUID(),
          data: {
            featureId: config.featureId,
            tenantId: auth.actor.tenantId,
            phase: degraded ? "degraded-fallback" : "healthy",
            count: records.length,
            latencyMs,
            correlation_id: correlationId,
          },
        },
        { event: "snapshot", id: randomUUID(), data: { records } },
      ]);
      return new Response(stream, {
        status: 200,
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-store",
          Connection: "keep-alive",
          "X-Correlation-Id": correlationId,
        },
      });
    }
    return jsonResponse({ data: records, degraded, latencyMs }, 200, correlationId);
  } catch (error) {
    if (error instanceof AlcalenDomainInvariantError)
      return reject(error.status, error.code, error.message, correlationId);
    circuit.recordFailure(auth.actor.tenantId);
    const message = "Persistence layer unavailable";
    return ses2ErrorResponse({
      status: 503,
      code: "OWN18_PROVIDER_UNAVAILABLE",
      message,
      retryable: true,
      degradedFallbackUsed: false,
      correlationId,
    });
  }
}

function checkDag(dag: { nodes: string[]; edges: DagEdge[] } | null | undefined, correlationId: string) {
  if (dag) {
    const dagCheck = validateAcyclicDag(dag.nodes, dag.edges);
    if (!dagCheck.valid) {
      return ses2ErrorResponse({
        status: 400,
        code: "DAG_CYCLE_DETECTED",
        message: "Cyclic workflow graph rejected by Kahn topological sort",
        retryable: false,
        degradedFallbackUsed: false,
        correlationId,
        extra: { cycleNodes: dagCheck.cycleNodes },
      });
    }
  }

  return null;
}

async function handleAlcalenPost<
  TCreate extends Record<string, unknown>,
  TUpdate extends Record<string, unknown>,
>(
  request: Request,
  config: AlcalenRouteRuntimeConfig<TCreate, TUpdate>,
  circuit: TenantCircuitBreaker,
  limiter: TenantTokenBucketLimiter,
  reserve?: ReserveCreate
): Promise<Response> {
  const startMs = performance.now();
  const headers = headersToRecord(request.headers);
  const correlationId = resolveCorrelationId(headers);
  const auth = await config.resolveAuth({
    headers,
    requestedTenantId: new URL(request.url).searchParams.get("tenantId") ?? undefined,
    requiredRoles: ["admin", "operator", "service"],
  });
  if (!auth.ok) return reject(auth.status, auth.body.error.code, auth.body.error.message, correlationId);

  const limited = rateLimit(limiter, auth.actor.tenantId, correlationId);
  if (limited) return limited;

  const rawBody = await parseTenantBody(request, auth.actor.tenantId, correlationId);
  if (rawBody instanceof Response) return rawBody;
  const parsed = config.createSchema.safeParse(rawBody);
  if (!parsed.success) {
    return ses2ErrorResponse({
      status: 400,
      code: "VALIDATION_ERROR",
      message: "Payload failed Zod schema validation",
      retryable: false,
      degradedFallbackUsed: false,
      correlationId,
      extra: { issues: parsed.error.issues },
    });
  }

  const invalidDag = checkDag(config.extractDag?.(parsed.data), correlationId);
  if (invalidDag) return invalidDag;

  const idempotencyKey =
    headers["idempotency-key"] ??
    (typeof parsed.data.idempotencyKey === "string" ? parsed.data.idempotencyKey : randomUUID());
  const degraded = circuit.isOpen(auth.actor.tenantId);

  let domainPayload: Record<string, unknown>;
  try {
    domainPayload = config.computeDomainPayload
      ? config.computeDomainPayload(parsed.data, auth.actor, degraded)
      : { ...parsed.data, degradedFallback: degraded };
  } catch (error) {
    if (error instanceof AlcalenDomainInvariantError) {
      return ses2ErrorResponse({
        status: error.status,
        code: error.code,
        message: error.message,
        retryable: error.status === 503,
        degradedFallbackUsed: degraded,
        correlationId,
      });
    }
    throw error;
  }

  try {
    if (
      !/^[!-~]{1,200}$/.test(idempotencyKey) ||
      (headers["idempotency-key"] &&
        parsed.data.idempotencyKey !== undefined &&
        parsed.data.idempotencyKey !== idempotencyKey)
    ) {
      return reject(
        400,
        "INVALID_IDEMPOTENCY_KEY",
        "Supply a single nonempty idempotency key up to 200 characters",
        correlationId
      );
    }
    if (reserve && !(await reserve(auth.actor.tenantId, idempotencyKey, computeAuditChecksum(parsed.data)))) {
      return reject(409, "IDEMPOTENCY_CONFLICT", "Key already used for a different request", correlationId);
    }
    const prepare = config.prepareCreate;
    const { record, deduplicated } = await config.repository.createOrDeduplicate({
      tenantId: auth.actor.tenantId,
      idempotencyKey,
      status: initialAlcalenStatus(config.featureId, degraded),
      payload: domainPayload,
      prepare: prepare ? () => prepare(parsed.data, auth.actor, domainPayload) : undefined,
    });

    const latencyMs = Number((performance.now() - startMs).toFixed(3));
    if (!deduplicated) {
      await config.repository.recordImmutableUsage({
        tenantId: auth.actor.tenantId,
        operation: "CREATE",
        unitsConsumed: 1,
        latencyMs,
      });
    }

    const event: CloudEventEnvelope<{ recordId: string; deduplicated: boolean; degraded: boolean }> =
      createCloudEvent({
        source: config.routePath,
        type: config.eventType,
        subject: record.id,
        tenantId: auth.actor.tenantId,
        data: { recordId: record.id, deduplicated, degraded },
        signingSecret: config.signingSecret,
      });

    return jsonResponse(
      { data: record, deduplicated, degraded, latencyMs, event },
      deduplicated ? 200 : 201,
      correlationId
    );
  } catch (error) {
    if (error instanceof AlcalenDomainInvariantError)
      return reject(error.status, error.code, error.message, correlationId);
    circuit.recordFailure(auth.actor.tenantId);
    const message = "Persistence layer unavailable";
    return ses2ErrorResponse({
      status: 503,
      code: "OWN18_PROVIDER_UNAVAILABLE",
      message,
      retryable: true,
      degradedFallbackUsed: false,
      correlationId,
    });
  }
}

async function handleAlcalenPatch<
  TCreate extends Record<string, unknown>,
  TUpdate extends Record<string, unknown>,
>(
  request: Request,
  config: AlcalenRouteRuntimeConfig<TCreate, TUpdate>,
  circuit: TenantCircuitBreaker,
  limiter: TenantTokenBucketLimiter
): Promise<Response> {
  const startMs = performance.now();
  const headers = headersToRecord(request.headers);
  const correlationId = resolveCorrelationId(headers);
  const auth = await config.resolveAuth({
    headers,
    requestedTenantId: new URL(request.url).searchParams.get("tenantId") ?? undefined,
    requiredRoles: ["admin", "operator", "service"],
  });
  if (!auth.ok) return reject(auth.status, auth.body.error.code, auth.body.error.message, correlationId);

  const limited = rateLimit(limiter, auth.actor.tenantId, correlationId);
  if (limited) return limited;

  const rawBody = await parseTenantBody(request, auth.actor.tenantId, correlationId);
  if (rawBody instanceof Response) return rawBody;
  const parsed = config.updateSchema.safeParse(rawBody);
  if (!parsed.success) {
    return ses2ErrorResponse({
      status: 400,
      code: "VALIDATION_ERROR",
      message: "Update payload failed Zod schema validation",
      retryable: false,
      degradedFallbackUsed: false,
      correlationId,
      extra: { issues: parsed.error.issues },
    });
  }

  const id = String(parsed.data.id ?? "");
  const expectedVersion = Number(parsed.data.expectedVersion ?? -1);
  const status = typeof parsed.data.status === "string" ? parsed.data.status : undefined;
  if (!id || !Number.isInteger(expectedVersion) || expectedVersion < 1) {
    return ses2ErrorResponse({
      status: 400,
      code: "VALIDATION_ERROR",
      message: "id and expectedVersion (>=1) are required",
      retryable: false,
      degradedFallbackUsed: false,
      correlationId,
    });
  }

  const degraded = circuit.isOpen(auth.actor.tenantId);
  try {
    const { id: _id, expectedVersion: _version, status: _status, ...patch } = parsed.data;
    const result = await config.repository.updateWithOptimisticLock({
      tenantId: auth.actor.tenantId,
      id,
      expectedVersion,
      status,
      payload: patch,
    });
    if (!result.updated) {
      return result.reason === "VERSION_CONFLICT"
        ? ses2ErrorResponse({
            status: 409,
            code: "VERSION_CONFLICT",
            message: "Optimistic locking version mismatch",
            retryable: true,
            degradedFallbackUsed: degraded,
            correlationId,
          })
        : ses2ErrorResponse({
            status: 404,
            code: "NOT_FOUND",
            message: "Record not found",
            retryable: false,
            degradedFallbackUsed: degraded,
            correlationId,
          });
    }

    const latencyMs = Number((performance.now() - startMs).toFixed(3));
    await config.repository.recordImmutableUsage({
      tenantId: auth.actor.tenantId,
      operation: "UPDATE",
      unitsConsumed: 1,
      latencyMs,
    });
    const event = createCloudEvent({
      source: config.routePath,
      type: `${config.eventType}.updated`,
      subject: result.record.id,
      tenantId: auth.actor.tenantId,
      data: { recordId: result.record.id, version: result.record.version, degraded },
      signingSecret: config.signingSecret,
    });
    return jsonResponse({ data: result.record, degraded, latencyMs, event }, 200, correlationId);
  } catch (error) {
    if (error instanceof AlcalenDomainInvariantError)
      return reject(error.status, error.code, error.message, correlationId);
    circuit.recordFailure(auth.actor.tenantId);
    const message = "Persistence layer unavailable";
    return ses2ErrorResponse({
      status: 503,
      code: "OWN18_PROVIDER_UNAVAILABLE",
      message,
      retryable: true,
      degradedFallbackUsed: false,
      correlationId,
    });
  }
}

async function handleAlcalenDelete<
  TCreate extends Record<string, unknown>,
  TUpdate extends Record<string, unknown>,
>(
  request: Request,
  config: AlcalenRouteRuntimeConfig<TCreate, TUpdate>,
  circuit: TenantCircuitBreaker,
  limiter: TenantTokenBucketLimiter
): Promise<Response> {
  const startMs = performance.now();
  const headers = headersToRecord(request.headers);
  const correlationId = resolveCorrelationId(headers);
  const auth = await config.resolveAuth({
    headers,
    requestedTenantId: new URL(request.url).searchParams.get("tenantId") ?? undefined,
    requiredRoles: ["admin", "operator"],
  });
  if (!auth.ok) return reject(auth.status, auth.body.error.code, auth.body.error.message, correlationId);

  const limited = rateLimit(limiter, auth.actor.tenantId, correlationId);
  if (limited) return limited;

  const id = new URL(request.url).searchParams.get("id");
  if (!id) {
    return ses2ErrorResponse({
      status: 400,
      code: "VALIDATION_ERROR",
      message: "Query parameter id is required",
      retryable: false,
      degradedFallbackUsed: false,
      correlationId,
    });
  }

  const degraded = circuit.isOpen(auth.actor.tenantId);
  try {
    const rawVersion = new URL(request.url).searchParams.get("expectedVersion");
    const version = rawVersion === null ? undefined : Number(rawVersion);
    if (version !== undefined && (!Number.isSafeInteger(version) || version < 1)) {
      return reject(400, "VALIDATION_ERROR", "Invalid expectedVersion", correlationId);
    }
    const deleted = await config.repository.softDelete(auth.actor.tenantId, id, version);
    if (!deleted) {
      return ses2ErrorResponse({
        status: 404,
        code: "NOT_FOUND",
        message: "Record not found",
        retryable: false,
        degradedFallbackUsed: degraded,
        correlationId,
      });
    }

    const latencyMs = Number((performance.now() - startMs).toFixed(3));
    await config.repository.recordImmutableUsage({
      tenantId: auth.actor.tenantId,
      operation: "DELETE",
      unitsConsumed: 0,
      latencyMs,
    });
    const event = createCloudEvent({
      source: config.routePath,
      type: `${config.eventType}.deleted`,
      subject: id,
      tenantId: auth.actor.tenantId,
      data: { recordId: id, deleted: true, degraded },
      signingSecret: config.signingSecret,
    });
    return jsonResponse({ deleted: true, id, degraded, latencyMs, event }, 200, correlationId);
  } catch (error) {
    if (error instanceof AlcalenDomainInvariantError)
      return reject(error.status, error.code, error.message, correlationId);
    circuit.recordFailure(auth.actor.tenantId);
    const message = "Persistence layer unavailable";
    return ses2ErrorResponse({
      status: 503,
      code: "OWN18_PROVIDER_UNAVAILABLE",
      message,
      retryable: true,
      degradedFallbackUsed: false,
      correlationId,
    });
  }
}

function createAlcalenFeatureRouteHandlers<
  TCreate extends Record<string, unknown>,
  TUpdate extends Record<string, unknown>,
>(config: AlcalenRouteRuntimeConfig<TCreate, TUpdate>) {
  const circuit = config.circuitBreaker ?? new TenantCircuitBreaker();
  const limiter = config.rateLimiter ?? new TenantTokenBucketLimiter();
  async function execute(req: Request, run: () => Promise<Response>, write: boolean) {
    const headers = headersToRecord(req.headers);
    const correlationId = resolveCorrelationId(headers);
    try {
      if (write && headers.cookie && !headers.authorization && !headers["x-api-key"]) {
        const origin = new URL(runtimeEnv.NEXTAUTH_URL || req.url).origin;
        if (headers.origin !== origin)
          return reject(403, "INVALID_ORIGIN", "Same-origin session request required", correlationId);
      }
      return await run();
    } catch {
      return unavailable(req);
    }
  }
  return {
    GET: (req: Request) => execute(req, () => handleAlcalenGet(req, config, circuit, limiter), false),
    POST: (req: Request, reserve?: ReserveCreate) =>
      execute(req, () => handleAlcalenPost(req, config, circuit, limiter, reserve), true),
    PATCH: (req: Request) => execute(req, () => handleAlcalenPatch(req, config, circuit, limiter), true),
    DELETE: (req: Request) => execute(req, () => handleAlcalenDelete(req, config, circuit, limiter), true),
    circuit,
    limiter,
  };
}

export { AlcalenDomainInvariantError, PrismaAlcalenStateRepository, createAlcalenFeatureRouteHandlers };
export type { AlcalenRouteRuntimeConfig, LivePrismaStateRepository };

export { unavailable };
export type { ReserveCreate };
