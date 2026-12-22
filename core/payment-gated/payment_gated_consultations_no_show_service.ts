import { createHash, randomUUID } from "node:crypto";
import type { PaymentGatedAdapter } from "./payment_gated_consultations_no_show_adapter";
import type { PaymentGatedRepository } from "./payment_gated_consultations_no_show_repository";
import type {
  LedgerEventType,
  PaymentGatedPatch,
  PaymentGatedPayload,
  PaymentGatedState,
  PaymentGatedStatus,
  PaymentLedgerEntry,
  PaymentWebhook,
} from "./payment_gated_consultations_no_show_schema";
import {
  PaymentGatedPatchSchema,
  PaymentGatedRequestSchema,
  PaymentWebhookSchema,
} from "./payment_gated_consultations_no_show_schema";

const PAYMENT_GATED_EVENT_TYPE = "com.meridian.r18.payment_gated_consultations_no_show.v1" as const;

interface ProgressEvent {
  readonly stage: "VALIDATED" | "IDEMPOTENCY_CHECKED" | "SCORING_COMPLETED" | "PERSISTED" | "EVENT_EMITTED";
  readonly percent: number;
  readonly message: string;
  readonly timestampIso: string;
  readonly metadata?: Record<string, unknown>;
}

type ProgressSink = (event: ProgressEvent) => void | Promise<void>;

interface DomainEventEnvelope {
  readonly eventId: string;
  readonly eventType: typeof PAYMENT_GATED_EVENT_TYPE;
  readonly tenantId: string;
  readonly aggregateId: string;
  readonly version: number;
  readonly occurredAtIso: string;
  readonly auditChecksum: string;
  readonly data: {
    readonly status: PaymentGatedStatus;
    readonly riskScore: number;
    readonly holdAmountCents: number;
    readonly currency: string;
    readonly scoringMode: "CALIBRATED_POOL" | "DETERMINISTIC_FALLBACK";
    readonly degradedFallback: boolean;
  };
}

type DomainEventPublisher = (event: DomainEventEnvelope) => void | Promise<void>;

interface EvaluateConsultationResult {
  readonly state: PaymentGatedState;
  readonly ledgerEntry: PaymentLedgerEntry | null;
  readonly idempotentReplay: boolean;
  readonly event: DomainEventEnvelope | null;
  readonly progress: readonly ProgressEvent[];
}

interface TransitionConsultationResult {
  readonly state: PaymentGatedState;
  readonly ledgerEntry: PaymentLedgerEntry;
  readonly event: DomainEventEnvelope;
}

interface WebhookProcessResult {
  readonly state: PaymentGatedState;
  readonly ledgerEntry: PaymentLedgerEntry | null;
  readonly idempotentReplay: boolean;
  readonly event: DomainEventEnvelope | null;
}

interface ServiceDependencies {
  readonly repository: PaymentGatedRepository;
  readonly adapter: PaymentGatedAdapter;
  readonly eventPublisher?: DomainEventPublisher;
  readonly now?: () => Date;
}

class ValidationError extends Error {
  readonly issues: readonly { readonly path: string; readonly message: string }[];

  constructor(issues: readonly { readonly path: string; readonly message: string }[]) {
    super(`Validation failed: ${issues.map((i) => `${i.path}: ${i.message}`).join("; ")}`);
    this.name = "ValidationError";
    this.issues = issues;
  }
}

class WebhookSignatureError extends Error {
  constructor(message = "Invalid HMAC-SHA256 webhook signature") {
    super(message);
    this.name = "WebhookSignatureError";
  }
}

class ResourceNotFoundError extends Error {
  readonly resourceId: string;

  constructor(resourceId: string) {
    super(`Consultation payment-gate state not found: ${resourceId}`);
    this.name = "ResourceNotFoundError";
    this.resourceId = resourceId;
  }
}

class InvalidStateTransitionError extends Error {
  readonly currentStatus: PaymentGatedStatus;
  readonly attemptedAction: string;

  constructor(currentStatus: PaymentGatedStatus, attemptedAction: string) {
    super(`Cannot perform ${attemptedAction} from state ${currentStatus}`);
    this.name = "InvalidStateTransitionError";
    this.currentStatus = currentStatus;
    this.attemptedAction = attemptedAction;
  }
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value !== null && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = canonicalize((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

function sha256Hex(payload: unknown): string {
  const serialized = JSON.stringify(canonicalize(payload));
  return createHash("sha256").update(serialized, "utf8").digest("hex");
}

function computeStateAuditChecksum(input: {
  readonly id: string;
  readonly tenantId: string;
  readonly idempotencyKey: string;
  readonly version: number;
  readonly status: PaymentGatedStatus;
  readonly riskScore: number;
  readonly holdAmountCents: number;
  readonly currency: string;
  readonly payloadJson: PaymentGatedPayload;
}): string {
  return sha256Hex(input);
}

function computeLedgerEntryChecksum(input: {
  readonly ledgerId: string;
  readonly stateId: string;
  readonly tenantId: string;
  readonly eventType: LedgerEventType;
  readonly amountCents: number;
  readonly platformFeeCents: number;
  readonly currency: string;
  readonly externalReference: string | null;
  readonly metadataJson: Record<string, unknown>;
  readonly createdAt: string;
}): string {
  return sha256Hex(input);
}

const TERMINAL_STATUSES: ReadonlySet<PaymentGatedStatus> = new Set<PaymentGatedStatus>([
  "CAPTURED",
  "RELEASED",
  "NO_SHOW_FORFEITED",
  "CANCELLED",
]);

function mapPatchAction(
  currentStatus: PaymentGatedStatus,
  action: PaymentGatedPatch["action"]
): { readonly nextStatus: PaymentGatedStatus; readonly ledgerEventType: LedgerEventType } {
  if (TERMINAL_STATUSES.has(currentStatus)) {
    throw new InvalidStateTransitionError(currentStatus, action);
  }

  switch (action) {
    case "AUTHORIZE_HOLD":
      return { nextStatus: "HOLD_AUTHORIZED", ledgerEventType: "HOLD_AUTHORIZED" };
    case "CAPTURE_HOLD":
      return { nextStatus: "CAPTURED", ledgerEventType: "HOLD_CAPTURED" };
    case "RELEASE_HOLD":
      return { nextStatus: "RELEASED", ledgerEventType: "HOLD_RELEASED" };
    case "MARK_NO_SHOW":
      return { nextStatus: "NO_SHOW_FORFEITED", ledgerEventType: "NO_SHOW_PENALTY_APPLIED" };
    case "CANCEL":
      return { nextStatus: "CANCELLED", ledgerEventType: "HOLD_RELEASED" };
  }
}

function mapWebhookEvent(
  currentStatus: PaymentGatedStatus,
  eventType: PaymentWebhook["eventType"]
): { readonly nextStatus: PaymentGatedStatus; readonly ledgerEventType: LedgerEventType } {
  if (TERMINAL_STATUSES.has(currentStatus)) {
    throw new InvalidStateTransitionError(currentStatus, eventType);
  }

  switch (eventType) {
    case "payment_hold.authorized":
      return { nextStatus: "HOLD_AUTHORIZED", ledgerEventType: "HOLD_AUTHORIZED" };
    case "payment_hold.captured":
      return { nextStatus: "CAPTURED", ledgerEventType: "HOLD_CAPTURED" };
    case "payment_hold.released":
      return { nextStatus: "RELEASED", ledgerEventType: "HOLD_RELEASED" };
    case "consultation.no_show":
      return { nextStatus: "NO_SHOW_FORFEITED", ledgerEventType: "NO_SHOW_PENALTY_APPLIED" };
    case "consultation.cancelled":
      return { nextStatus: "CANCELLED", ledgerEventType: "HOLD_RELEASED" };
  }
}

class PaymentGatedConsultationsNoShowService {
  private readonly repository: PaymentGatedRepository;
  private readonly adapter: PaymentGatedAdapter;
  private readonly eventPublisher: DomainEventPublisher | null;
  private readonly now: () => Date;

  constructor(deps: ServiceDependencies) {
    this.repository = deps.repository;
    this.adapter = deps.adapter;
    this.eventPublisher = deps.eventPublisher ?? null;
    this.now = deps.now ?? ((): Date => new Date());
  }

  private buildEvent(state: PaymentGatedState, occurredAtIso: string): DomainEventEnvelope {
    return {
      eventId: randomUUID(),
      eventType: PAYMENT_GATED_EVENT_TYPE,
      tenantId: state.tenantId,
      aggregateId: state.id,
      version: state.version,
      occurredAtIso,
      auditChecksum: state.auditChecksum,
      data: {
        status: state.status,
        riskScore: state.riskScore,
        holdAmountCents: state.holdAmountCents,
        currency: state.currency,
        scoringMode: state.payloadJson.assessment.scoringMode,
        degradedFallback: state.payloadJson.assessment.degradedFallback,
      },
    };
  }

  // biome-ignore lint/complexity/noExcessiveLinesPerFunction: transactional multi-stage handler kept cohesive for linear auditability
  async evaluateAndGateConsultation(
    tenantId: string,
    rawInput: unknown,
    options?: { readonly onProgress?: ProgressSink }
  ): Promise<EvaluateConsultationResult> {
    const progress: ProgressEvent[] = [];
    const emitProgress = async (
      stage: ProgressEvent["stage"],
      percent: number,
      message: string,
      metadata?: Record<string, unknown>
    ): Promise<void> => {
      const ev: ProgressEvent = {
        stage,
        percent,
        message,
        timestampIso: this.now().toISOString(),
        ...(metadata ? { metadata } : {}),
      };
      progress.push(ev);
      if (options?.onProgress) {
        await options.onProgress(ev);
      }
    };

    const parsedResult = PaymentGatedRequestSchema.safeParse(rawInput);
    if (!parsedResult.success) {
      throw new ValidationError(
        parsedResult.error.issues.map((issue) => ({
          path: issue.path.join(".") || "root",
          message: issue.message,
        }))
      );
    }
    const request = parsedResult.data;

    await emitProgress("VALIDATED", 20, "Request schema validated", {
      schemaVersion: request.schemaVersion,
    });

    const existing = await this.repository.findByIdempotencyKey(tenantId, request.idempotencyKey);
    await emitProgress("IDEMPOTENCY_CHECKED", 40, existing ? "Idempotent replay hit" : "New request");
    if (existing) {
      return {
        state: existing,
        ledgerEntry: null,
        idempotentReplay: true,
        event: null,
        progress,
      };
    }

    const assessment = await this.adapter.evaluateNoShowAndHold(tenantId, request);
    await emitProgress("SCORING_COMPLETED", 70, "No-show risk and payment hold computed", {
      riskScore: assessment.riskScore,
      holdPolicyTier: assessment.holdPolicyTier,
      scoringMode: assessment.scoringMode,
      degradedFallback: assessment.degradedFallback,
      latencyMs: assessment.latencyMs,
    });

    const nowIso = this.now().toISOString();
    const stateId = randomUUID();
    let initialStatus: PaymentGatedStatus = "HOLD_REQUIRED";
    if (assessment.holdPolicyTier === "WAIVED") {
      initialStatus = "WAIVED";
    } else if (assessment.degradedFallback) {
      initialStatus = "DEGRADED_FALLBACK";
    }

    const payloadJson: PaymentGatedPayload = {
      schemaVersion: "1.0",
      consultation: request.consultation,
      attendeeHistory: request.attendeeHistory,
      assessment,
    };

    const auditChecksum = computeStateAuditChecksum({
      id: stateId,
      tenantId,
      idempotencyKey: request.idempotencyKey,
      version: 1,
      status: initialStatus,
      riskScore: assessment.riskScore,
      holdAmountCents: assessment.holdAmountCents,
      currency: assessment.currency,
      payloadJson,
    });

    const state: PaymentGatedState = {
      id: stateId,
      tenantId,
      idempotencyKey: request.idempotencyKey,
      version: 1,
      status: initialStatus,
      riskScore: assessment.riskScore,
      holdAmountCents: assessment.holdAmountCents,
      currency: assessment.currency,
      payloadJson,
      auditChecksum,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const ledgerId = randomUUID();
    const ledgerEventType: LedgerEventType =
      assessment.holdPolicyTier === "WAIVED" ? "FEE_WAIVED" : "HOLD_CREATED";
    const ledgerMetadata: Record<string, unknown> = {
      bookingId: request.consultation.bookingId,
      holdPolicyTier: assessment.holdPolicyTier,
      scoringMode: assessment.scoringMode,
      degradedFallback: assessment.degradedFallback,
      latencyMs: assessment.latencyMs,
    };

    const entryChecksum = computeLedgerEntryChecksum({
      ledgerId,
      stateId,
      tenantId,
      eventType: ledgerEventType,
      amountCents: assessment.holdAmountCents,
      platformFeeCents: assessment.platformFeeCents,
      currency: assessment.currency,
      externalReference: request.consultation.bookingId,
      metadataJson: ledgerMetadata,
      createdAt: nowIso,
    });

    const ledgerEntry: PaymentLedgerEntry = {
      ledgerId,
      stateId,
      tenantId,
      eventType: ledgerEventType,
      amountCents: assessment.holdAmountCents,
      platformFeeCents: assessment.platformFeeCents,
      currency: assessment.currency,
      externalReference: request.consultation.bookingId,
      metadataJson: ledgerMetadata,
      entryChecksum,
      createdAt: nowIso,
    };

    const saved = await this.repository.createWithLedger(state, ledgerEntry);
    await emitProgress("PERSISTED", 90, "State and immutable ledger entry persisted", {
      stateId: saved.id,
      version: saved.version,
    });

    const event = this.buildEvent(saved, nowIso);
    if (this.eventPublisher) {
      await this.eventPublisher(event);
    }
    await emitProgress("EVENT_EMITTED", 100, "Domain event published", {
      eventType: event.eventType,
      eventId: event.eventId,
    });

    return {
      state: saved,
      ledgerEntry,
      idempotentReplay: false,
      event,
      progress,
    };
  }

  async *streamEvaluateConsultation(
    tenantId: string,
    rawInput: unknown
  ): AsyncGenerator<ProgressEvent, EvaluateConsultationResult, void> {
    const buffer: ProgressEvent[] = [];
    const result = await this.evaluateAndGateConsultation(tenantId, rawInput, {
      onProgress: (ev) => {
        buffer.push(ev);
      },
    });
    for (const ev of buffer) {
      yield ev;
    }
    return result;
  }

  async getConsultationState(
    tenantId: string,
    id: string
  ): Promise<{ readonly state: PaymentGatedState; readonly ledger: readonly PaymentLedgerEntry[] } | null> {
    const state = await this.repository.findById(tenantId, id);
    if (!state) {
      return null;
    }
    const ledger = await this.repository.listLedgerEntries(tenantId, id);
    return { state, ledger };
  }

  async listConsultationStates(tenantId: string, limit = 50): Promise<readonly PaymentGatedState[]> {
    return this.repository.listByTenant(tenantId, limit);
  }

  async transitionConsultationState(
    tenantId: string,
    id: string,
    rawPatch: unknown
  ): Promise<TransitionConsultationResult> {
    const parsedPatch = PaymentGatedPatchSchema.safeParse(rawPatch);
    if (!parsedPatch.success) {
      throw new ValidationError(
        parsedPatch.error.issues.map((issue) => ({
          path: issue.path.join(".") || "root",
          message: issue.message,
        }))
      );
    }
    const patch = parsedPatch.data;

    const current = await this.repository.findById(tenantId, id);
    if (!current) {
      throw new ResourceNotFoundError(id);
    }

    const { nextStatus, ledgerEventType } = mapPatchAction(current.status, patch.action);
    const nowIso = this.now().toISOString();
    const nextVersion = current.version + 1;
    const nextPayload: PaymentGatedPayload = {
      ...current.payloadJson,
      ...(patch.reason ? { lastTransitionReason: patch.reason } : {}),
      ...(patch.providerReference ? { providerReference: patch.providerReference } : {}),
    };

    const nextAuditChecksum = computeStateAuditChecksum({
      id: current.id,
      tenantId: current.tenantId,
      idempotencyKey: current.idempotencyKey,
      version: nextVersion,
      status: nextStatus,
      riskScore: current.riskScore,
      holdAmountCents: current.holdAmountCents,
      currency: current.currency,
      payloadJson: nextPayload,
    });

    const nextState: PaymentGatedState = {
      ...current,
      version: nextVersion,
      status: nextStatus,
      payloadJson: nextPayload,
      auditChecksum: nextAuditChecksum,
      updatedAt: nowIso,
    };

    const ledgerId = randomUUID();
    const ledgerMetadata: Record<string, unknown> = {
      action: patch.action,
      previousStatus: current.status,
      nextStatus,
      ...(patch.reason ? { reason: patch.reason } : {}),
    };
    const entryChecksum = computeLedgerEntryChecksum({
      ledgerId,
      stateId: current.id,
      tenantId,
      eventType: ledgerEventType,
      amountCents: current.holdAmountCents,
      platformFeeCents: current.payloadJson.assessment.platformFeeCents,
      currency: current.currency,
      externalReference: patch.providerReference ?? current.payloadJson.providerReference ?? null,
      metadataJson: ledgerMetadata,
      createdAt: nowIso,
    });

    const ledgerEntry: PaymentLedgerEntry = {
      ledgerId,
      stateId: current.id,
      tenantId,
      eventType: ledgerEventType,
      amountCents: current.holdAmountCents,
      platformFeeCents: current.payloadJson.assessment.platformFeeCents,
      currency: current.currency,
      externalReference: patch.providerReference ?? current.payloadJson.providerReference ?? null,
      metadataJson: ledgerMetadata,
      entryChecksum,
      createdAt: nowIso,
    };

    const updated = await this.repository.updateWithOptimisticLock(
      tenantId,
      id,
      patch.expectedVersion,
      nextState,
      ledgerEntry
    );

    const event = this.buildEvent(updated, nowIso);
    if (this.eventPublisher) {
      await this.eventPublisher(event);
    }

    return { state: updated, ledgerEntry, event };
  }

  async processSignedWebhook(
    tenantId: string,
    rawBody: string,
    signatureHeader: string,
    webhookSecret: string
  ): Promise<WebhookProcessResult> {
    const verified = this.adapter.verifyWebhookSignature(rawBody, signatureHeader, webhookSecret);
    if (!verified) {
      throw new WebhookSignatureError();
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawBody);
    } catch {
      throw new ValidationError([{ path: "body", message: "Webhook payload must be valid JSON" }]);
    }

    const parsedWebhook = PaymentWebhookSchema.safeParse(parsedJson);
    if (!parsedWebhook.success) {
      throw new ValidationError(
        parsedWebhook.error.issues.map((issue) => ({
          path: issue.path.join(".") || "root",
          message: issue.message,
        }))
      );
    }
    const webhook = parsedWebhook.data;

    const current = await this.repository.findById(tenantId, webhook.stateId);
    if (!current) {
      throw new ResourceNotFoundError(webhook.stateId);
    }

    if (current.payloadJson.lastWebhookEventId === webhook.eventId) {
      return {
        state: current,
        ledgerEntry: null,
        idempotentReplay: true,
        event: null,
      };
    }

    const { nextStatus, ledgerEventType } = mapWebhookEvent(current.status, webhook.eventType);
    const nowIso = this.now().toISOString();
    const nextVersion = current.version + 1;
    const nextPayload: PaymentGatedPayload = {
      ...current.payloadJson,
      lastWebhookEventId: webhook.eventId,
      providerReference: webhook.providerReference,
      lastTransitionReason: `Webhook ${webhook.eventType}`,
    };

    const nextAuditChecksum = computeStateAuditChecksum({
      id: current.id,
      tenantId: current.tenantId,
      idempotencyKey: current.idempotencyKey,
      version: nextVersion,
      status: nextStatus,
      riskScore: current.riskScore,
      holdAmountCents: current.holdAmountCents,
      currency: current.currency,
      payloadJson: nextPayload,
    });

    const nextState: PaymentGatedState = {
      ...current,
      version: nextVersion,
      status: nextStatus,
      payloadJson: nextPayload,
      auditChecksum: nextAuditChecksum,
      updatedAt: nowIso,
    };

    const ledgerId = randomUUID();
    const ledgerMetadata: Record<string, unknown> = {
      webhookEventId: webhook.eventId,
      webhookEventType: webhook.eventType,
      occurredAtIso: webhook.occurredAtIso,
      signatureVerified: true,
    };
    const entryChecksum = computeLedgerEntryChecksum({
      ledgerId,
      stateId: current.id,
      tenantId,
      eventType: ledgerEventType,
      amountCents: webhook.amountCents,
      platformFeeCents: current.payloadJson.assessment.platformFeeCents,
      currency: webhook.currency,
      externalReference: webhook.providerReference,
      metadataJson: ledgerMetadata,
      createdAt: nowIso,
    });

    const ledgerEntry: PaymentLedgerEntry = {
      ledgerId,
      stateId: current.id,
      tenantId,
      eventType: ledgerEventType,
      amountCents: webhook.amountCents,
      platformFeeCents: current.payloadJson.assessment.platformFeeCents,
      currency: webhook.currency,
      externalReference: webhook.providerReference,
      metadataJson: ledgerMetadata,
      entryChecksum,
      createdAt: nowIso,
    };

    const updated = await this.repository.updateWithOptimisticLock(
      tenantId,
      current.id,
      current.version,
      nextState,
      ledgerEntry
    );

    const event = this.buildEvent(updated, nowIso);
    if (this.eventPublisher) {
      await this.eventPublisher(event);
    }

    return {
      state: updated,
      ledgerEntry,
      idempotentReplay: false,
      event,
    };
  }

  async deleteConsultationState(tenantId: string, id: string): Promise<boolean> {
    return this.repository.deleteById(tenantId, id);
  }
}

export {
  InvalidStateTransitionError,
  PAYMENT_GATED_EVENT_TYPE,
  PaymentGatedConsultationsNoShowService,
  ResourceNotFoundError,
  ValidationError,
  WebhookSignatureError,
  computeLedgerEntryChecksum,
  computeStateAuditChecksum,
};

export type {
  DomainEventEnvelope,
  DomainEventPublisher,
  EvaluateConsultationResult,
  ProgressEvent,
  ProgressSink,
  ServiceDependencies,
  TransitionConsultationResult,
  WebhookProcessResult,
};
