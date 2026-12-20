const BATCH16_ENDPOINTS = {
  "mobile-pwa-offline-host": "/api/v2/alcalen/mobile-pwa-offline-host",
  "post-meeting-outcome-capture": "/api/v2/alcalen/post-meeting-outcome-capture",
  "calendly-chilipiper-migrator": "/api/v2/alcalen/calendly-chilipiper-migrator",
  "open-weight-ai-model-registry": "/api/v2/alcalen/open-weight-ai-model-registry",
  "autonomous-nl-execution": "/api/v2/alcalen/autonomous-nl-execution",
} as const;

type Batch16Slug = keyof typeof BATCH16_ENDPOINTS;
type Batch16AuthMode = "session" | "bearer" | "apiKey";

interface Batch16AuthConfig {
  mode: Batch16AuthMode;
  credential?: string;
}

interface Batch16StateRecord {
  id: string;
  name: string;
  status: string;
  version: number;
  config: Record<string, unknown>;
  createdAt?: string;
  updatedAt?: string;
}

interface Batch16ListResponse {
  items: Batch16StateRecord[];
  degradedActive: boolean;
  degradedMessage: string;
}

interface Batch16MutationResponse {
  item: Batch16StateRecord;
}

interface Batch16DeleteResponse {
  deleted: boolean;
  id: string;
}

interface Batch16ErrorDetail {
  status: number;
  code: string;
  message: string;
  retryable: boolean;
}

interface Batch16RequestOptions {
  idempotencyKey?: string;
  expectedVersion?: number;
}

class Batch16ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryable: boolean;

  constructor(detail: Batch16ErrorDetail) {
    super(detail.message);
    this.name = "Batch16ApiError";
    this.status = detail.status;
    this.code = detail.code;
    this.retryable = detail.retryable;
  }
}

function mapBatch16HttpError(status: number, serverMessage?: string): Batch16ErrorDetail {
  const detail = serverMessage?.trim();
  if (status === 400) {
    return {
      status,
      code: "BAD_REQUEST",
      message: detail || "Invalid request payload. Review the submitted fields and try again.",
      retryable: false,
    };
  }
  if (status === 401) {
    return {
      status,
      code: "UNAUTHORIZED",
      message: detail || "Authentication required. Sign in or provide a valid Bearer token or API key.",
      retryable: false,
    };
  }
  if (status === 403) {
    return {
      status,
      code: "FORBIDDEN",
      message: detail || "Access denied. Check your tenant permissions for this resource.",
      retryable: false,
    };
  }
  if (status === 404) {
    return {
      status,
      code: "NOT_FOUND",
      message: detail || "Requested record was not found.",
      retryable: false,
    };
  }
  if (status === 409) {
    return {
      status,
      code: "CONFLICT",
      message: detail || "Version conflict detected. Refresh the panel and retry your change.",
      retryable: true,
    };
  }
  if (status === 429) {
    return {
      status,
      code: "RATE_LIMITED",
      message: detail || "Rate limit exceeded. Wait briefly before retrying.",
      retryable: true,
    };
  }
  if (status >= 500) {
    return {
      status,
      code: "SERVER_ERROR",
      message: detail || "Server error encountered. Please retry shortly.",
      retryable: true,
    };
  }
  return {
    status,
    code: "HTTP_ERROR",
    message: detail || `Request failed with status ${status}.`,
    retryable: false,
  };
}

function buildBatch16Headers(auth: Batch16AuthConfig, idempotencyKey?: string): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    "Content-Type": "application/json",
  };
  const trimmedKey = idempotencyKey?.trim() ?? "";
  if (trimmedKey.length > 0) {
    headers["Idempotency-Key"] = trimmedKey;
  }
  const credential = auth.credential?.trim() ?? "";
  if (auth.mode === "bearer" && credential.length > 0) {
    if (credential.toLowerCase().startsWith("bearer ")) {
      headers.Authorization = credential;
    } else {
      headers.Authorization = `Bearer ${credential}`;
    }
  } else if (auth.mode === "apiKey" && credential.length > 0) {
    headers["X-Api-Key"] = credential;
  }
  return headers;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseConfigField(raw: unknown): Record<string, unknown> {
  if (isObjectRecord(raw)) {
    return raw;
  }
  if (typeof raw === "string") {
    try {
      const parsed: unknown = JSON.parse(raw);
      return isObjectRecord(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  return {};
}

function normalizeBatch16Record(raw: unknown): Batch16StateRecord | null {
  if (!isObjectRecord(raw)) {
    return null;
  }
  let id = "";
  if (typeof raw.id === "string") {
    id = raw.id;
  } else if (raw.id !== undefined && raw.id !== null) {
    id = String(raw.id);
  }
  if (id.length === 0) {
    return null;
  }
  let name = id;
  if (typeof raw.name === "string") {
    name = raw.name;
  } else if (typeof raw.title === "string") {
    name = raw.title;
  }
  const status = typeof raw.status === "string" ? raw.status : "active";
  const version = typeof raw.version === "number" && Number.isFinite(raw.version) ? raw.version : 1;
  const config = parseConfigField(raw.config ?? raw.payload ?? raw.payloadJson);
  const createdAt = typeof raw.createdAt === "string" ? raw.createdAt : undefined;
  const updatedAt = typeof raw.updatedAt === "string" ? raw.updatedAt : undefined;
  return { id, name, status, version, config, createdAt, updatedAt };
}

async function readJsonSafe(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text.trim().length === 0) {
    return null;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { message: text };
  }
}

function extractErrorMessage(payload: unknown): string | undefined {
  if (!isObjectRecord(payload)) {
    return undefined;
  }
  if (typeof payload.message === "string") {
    return payload.message;
  }
  if (isObjectRecord(payload.error) && typeof payload.error.message === "string") {
    return payload.error.message;
  }
  return undefined;
}

function parseListPayload(payload: unknown): Batch16ListResponse {
  if (Array.isArray(payload)) {
    const items = payload
      .map(normalizeBatch16Record)
      .filter((item): item is Batch16StateRecord => item !== null);
    return { items, degradedActive: false, degradedMessage: "" };
  }
  if (!isObjectRecord(payload)) {
    return { items: [], degradedActive: false, degradedMessage: "" };
  }
  let rawList: unknown[] = [];
  if (Array.isArray(payload.data)) {
    rawList = payload.data;
  } else if (Array.isArray(payload.items)) {
    rawList = payload.items;
  }
  const items = rawList
    .map(normalizeBatch16Record)
    .filter((item): item is Batch16StateRecord => item !== null);
  const degradedActive = Boolean(payload.degraded ?? payload.degradedActive);
  const degradedMessage = typeof payload.degradedMessage === "string" ? payload.degradedMessage : "";
  return { items, degradedActive, degradedMessage };
}

function parseMutationPayload(
  payload: unknown,
  fallback: Record<string, unknown>,
  fallbackId?: string
): Batch16MutationResponse {
  let candidate: unknown = payload;
  if (isObjectRecord(payload)) {
    if (payload.data !== undefined) {
      candidate = payload.data;
    } else if (payload.item !== undefined) {
      candidate = payload.item;
    }
  }
  const normalized = normalizeBatch16Record(candidate);
  if (normalized) {
    return { item: normalized };
  }
  return {
    item: {
      id: fallbackId ?? "created",
      name: typeof fallback.name === "string" ? fallback.name : "Record",
      status: typeof fallback.status === "string" ? fallback.status : "active",
      version: 1,
      config: isObjectRecord(fallback.config) ? fallback.config : {},
    },
  };
}

class AlcalenBatch16CrudClient {
  private readonly auth: Batch16AuthConfig;
  private readonly fetchImpl: typeof fetch;

  constructor(auth: Batch16AuthConfig, fetchImpl: typeof fetch = globalThis.fetch) {
    this.auth = auth;
    this.fetchImpl = fetchImpl;
  }

  async list(slug: Batch16Slug): Promise<Batch16ListResponse> {
    const response = await this.fetchImpl(BATCH16_ENDPOINTS[slug], {
      method: "GET",
      headers: buildBatch16Headers(this.auth),
      credentials: "same-origin",
    });
    const payload = await readJsonSafe(response);
    if (!response.ok) {
      throw new Batch16ApiError(mapBatch16HttpError(response.status, extractErrorMessage(payload)));
    }
    return parseListPayload(payload);
  }

  async create(
    slug: Batch16Slug,
    input: Record<string, unknown>,
    options?: Batch16RequestOptions
  ): Promise<Batch16MutationResponse> {
    const response = await this.fetchImpl(BATCH16_ENDPOINTS[slug], {
      method: "POST",
      headers: buildBatch16Headers(this.auth, options?.idempotencyKey),
      credentials: "same-origin",
      body: JSON.stringify(input),
    });
    const payload = await readJsonSafe(response);
    if (!response.ok) {
      throw new Batch16ApiError(mapBatch16HttpError(response.status, extractErrorMessage(payload)));
    }
    return parseMutationPayload(payload, input);
  }

  async update(
    slug: Batch16Slug,
    id: string,
    input: Record<string, unknown>,
    options?: Batch16RequestOptions
  ): Promise<Batch16MutationResponse> {
    const url = `${BATCH16_ENDPOINTS[slug]}/${encodeURIComponent(id)}`;
    const expectedVersion =
      typeof input.expectedVersion === "number" ? input.expectedVersion : options?.expectedVersion;
    const bodyPayload = expectedVersion === undefined ? input : { ...input, expectedVersion };
    const response = await this.fetchImpl(url, {
      method: "PATCH",
      headers: buildBatch16Headers(this.auth, options?.idempotencyKey),
      credentials: "same-origin",
      body: JSON.stringify(bodyPayload),
    });
    const payload = await readJsonSafe(response);
    if (!response.ok) {
      throw new Batch16ApiError(mapBatch16HttpError(response.status, extractErrorMessage(payload)));
    }
    return parseMutationPayload(payload, bodyPayload, id);
  }

  async remove(
    slug: Batch16Slug,
    id: string,
    options?: Batch16RequestOptions
  ): Promise<Batch16DeleteResponse> {
    const baseUrl = `${BATCH16_ENDPOINTS[slug]}/${encodeURIComponent(id)}`;
    let url = baseUrl;
    if (typeof options?.expectedVersion === "number") {
      url = `${baseUrl}?expectedVersion=${encodeURIComponent(String(options.expectedVersion))}`;
    }
    const response = await this.fetchImpl(url, {
      method: "DELETE",
      headers: buildBatch16Headers(this.auth, options?.idempotencyKey),
      credentials: "same-origin",
    });
    if (!response.ok) {
      const payload = await readJsonSafe(response);
      throw new Batch16ApiError(mapBatch16HttpError(response.status, extractErrorMessage(payload)));
    }
    return { deleted: true, id };
  }
}

function createBatch16CrudClient(
  auth: Batch16AuthConfig,
  fetchImpl?: typeof fetch
): AlcalenBatch16CrudClient {
  return new AlcalenBatch16CrudClient(auth, fetchImpl);
}

export {
  AlcalenBatch16CrudClient,
  BATCH16_ENDPOINTS,
  Batch16ApiError,
  buildBatch16Headers,
  createBatch16CrudClient,
  mapBatch16HttpError,
};
export type {
  Batch16AuthConfig,
  Batch16AuthMode,
  Batch16DeleteResponse,
  Batch16ErrorDetail,
  Batch16ListResponse,
  Batch16MutationResponse,
  Batch16RequestOptions,
  Batch16Slug,
  Batch16StateRecord,
};
