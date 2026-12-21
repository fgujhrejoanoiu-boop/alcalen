interface UiCrudCreateInput {
  name: string;
  status: string;
  config: Record<string, unknown>;
}

interface UiCrudUpdateInput {
  id: string;
  name: string;
  status: string;
  config: Record<string, unknown>;
  expectedVersion?: number;
}

interface AlcalenFeatureUiAdapter {
  readonly allowedUpdateStatuses: readonly string[];
}

const FEATURE_ADAPTERS: Record<string, AlcalenFeatureUiAdapter> = {
  f01: { allowedUpdateStatuses: ["ACTIVE", "PAUSED", "DEGRADED_FALLBACK"] },
  f02: { allowedUpdateStatuses: ["ACTIVE", "QUALIFIED", "DISQUALIFIED", "DEGRADED_FALLBACK"] },
  f03: { allowedUpdateStatuses: ["ACTIVE", "LOCKED", "COMPLETED", "DEGRADED_FALLBACK"] },
  f04: { allowedUpdateStatuses: ["ACTIVE", "CAPTURED", "NO_SHOW_CHARGED", "RELEASED", "DEGRADED_FALLBACK"] },
  f05: { allowedUpdateStatuses: ["ACTIVE", "LOCKED_CLINICAL", "REVOKED", "DEGRADED_FALLBACK"] },
  f06: { allowedUpdateStatuses: ["ACTIVE", "RESCHEDULED", "REJECTED", "DEGRADED_FALLBACK"] },
  f07: { allowedUpdateStatuses: ["ACTIVE", "SUSPENDED", "REVOKED", "DEGRADED_FALLBACK"] },
  f08: { allowedUpdateStatuses: ["ACTIVE", "SYNCED", "CONFLICT", "PAUSED", "DEGRADED_FALLBACK"] },
  f09: { allowedUpdateStatuses: ["ACTIVE", "REVOKED", "DEGRADED_FALLBACK"] },
  f10: { allowedUpdateStatuses: ["ACTIVE", "COMPLETED", "BLOCKED_DLP", "DEGRADED_FALLBACK"] },
  f11: { allowedUpdateStatuses: ["ACTIVE", "PAUSED", "DEGRADED_FALLBACK"] },
  f12: {
    allowedUpdateStatuses: [
      "PENDING_APPROVAL",
      "APPROVED",
      "REJECTED",
      "AUTO_APPROVED",
      "EXECUTED",
      "DEGRADED_FALLBACK",
    ],
  },
  f13: { allowedUpdateStatuses: ["ACTIVE", "ENQUEUED", "DISPATCHED", "DEAD_LETTER", "DEGRADED_FALLBACK"] },
  f14: { allowedUpdateStatuses: ["ACTIVE", "REINDEXING", "DEGRADED_FALLBACK", "ARCHIVED"] },
  f15: { allowedUpdateStatuses: ["ACTIVE", "PASSED", "FAILED_GATE", "DEGRADED_FALLBACK"] },
  f16: {
    allowedUpdateStatuses: ["ACTIVE", "FROZEN_COMPATIBLE", "BREAKING_REJECTED", "DEPRECATED", "REVOKED"],
  },
  f17: { allowedUpdateStatuses: ["ACTIVE", "ARCHIVED", "RESTORING", "DEGRADED_FALLBACK"] },
  f18: { allowedUpdateStatuses: ["ACTIVE", "KEY_ROTATING", "REVOKED", "DEGRADED_FALLBACK"] },
  f19: { allowedUpdateStatuses: ["ACTIVE", "PAUSED", "COMPLETED", "DEGRADED_FALLBACK"] },
  f20: { allowedUpdateStatuses: ["ACTIVE", "OVERAGE_ALERT", "INVOICED", "DEGRADED_FALLBACK"] },
  f21: { allowedUpdateStatuses: ["ACTIVE", "BENCHMARKING", "SLA_BREACHED", "DEGRADED", "DISABLED"] },
  f22: { allowedUpdateStatuses: ["ACTIVE", "COMPACTING", "CLOSED", "DEGRADED_FALLBACK"] },
  f23: { allowedUpdateStatuses: ["ACTIVE", "PAUSED", "REVOKED", "DEGRADED_FALLBACK"] },
  f24: { allowedUpdateStatuses: ["QUEUED", "RENDERING", "COMPLETED", "ARCHIVED", "FAILED"] },
  f25: { allowedUpdateStatuses: ["ACTIVE"] },
  f26: { allowedUpdateStatuses: ["ACTIVE"] },
  f27: { allowedUpdateStatuses: ["ACTIVE", "SYNCED", "REVOKED", "DEGRADED_FALLBACK"] },
  f28: { allowedUpdateStatuses: ["ACTIVE", "INDEXED", "STALE", "DEGRADED_FALLBACK"] },
  f29: { allowedUpdateStatuses: ["ACTIVE", "STREAMING", "COMPLETED", "DEGRADED_FALLBACK"] },
  f30: { allowedUpdateStatuses: ["ACTIVE"] },
  f31: { allowedUpdateStatuses: ["ACTIVE"] },
  f32: { allowedUpdateStatuses: ["ACTIVE", "SUSPENDED", "REVOKED", "DEGRADED_FALLBACK"] },
  f33: { allowedUpdateStatuses: ["ACTIVE", "PUBLISHED", "ARCHIVED", "DEGRADED_FALLBACK"] },
  f34: { allowedUpdateStatuses: ["ACTIVE"] },
  f35: { allowedUpdateStatuses: ["ACTIVE", "COMPLETED", "BUDGET_HALTED", "DEGRADED_FALLBACK"] },
  f36: { allowedUpdateStatuses: ["ACTIVE"] },
  f37: { allowedUpdateStatuses: ["ACTIVE", "NEGOTIATED", "REVOKED", "DEGRADED_FALLBACK"] },
  f38: { allowedUpdateStatuses: ["ACTIVE", "HYDRATED", "DEGRADED_STANDALONE", "DEGRADED_FALLBACK"] },
  f39: { allowedUpdateStatuses: ["ACTIVE"] },
  f40: { allowedUpdateStatuses: ["ACTIVE", "BOUND", "STANDALONE_FALLBACK", "DEGRADED_FALLBACK"] },
  f41: { allowedUpdateStatuses: ["ACTIVE"] },
  f42: { allowedUpdateStatuses: ["ACTIVE", "SYNCED", "REBALANCING", "DEGRADED_FALLBACK"] },
  f43: { allowedUpdateStatuses: ["ACTIVE", "PAUSED", "REBALANCED", "DEGRADED_FALLBACK"] },
  f44: { allowedUpdateStatuses: ["ACTIVE", "SOLVED", "RELAXED_SUGGESTION", "DEGRADED_FALLBACK"] },
  f45: { allowedUpdateStatuses: ["ACTIVE"] },
  f46: { allowedUpdateStatuses: ["ACTIVE", "PAUSED", "BACKOFF_THROTTLED", "DEGRADED_FALLBACK"] },
  f47: { allowedUpdateStatuses: ["ACTIVE", "LOCKED", "RELEASED", "DEGRADED_FALLBACK"] },
  f48: {
    allowedUpdateStatuses: [
      "AUTHORIZED",
      "CAPTURED",
      "RELEASED",
      "REAUTH_PENDING",
      "CANCELLED",
      "DEGRADED_FALLBACK",
    ],
  },
  f49: {
    allowedUpdateStatuses: [
      "ACTIVE",
      "DRAFT_SYNCED",
      "QUEUED_OUTBOX_72H",
      "RECONCILED",
      "CANCELLED",
      "DEGRADED_FALLBACK",
    ],
  },
  f50: { allowedUpdateStatuses: ["ACTIVE", "PAUSED", "FALLBACK_ACTIVE", "ENDED", "DEGRADED_FALLBACK"] },
  f51: { allowedUpdateStatuses: ["ACTIVE", "CLARIFY_SENT", "BOOKED", "QUARANTINED", "DEGRADED_FALLBACK"] },
  f52: { allowedUpdateStatuses: ["ACTIVE", "GDPR_REDACTED", "FIRST_PARTY_QUERY_PASS", "ARCHIVED"] },
  f53: { allowedUpdateStatuses: ["ACTIVE", "PAUSED", "ANON_ICS_FALLBACK", "EXPIRED"] },
  f54: { allowedUpdateStatuses: ["ACTIVE", "CLAIMED", "EXPIRED", "CANCELLED"] },
  f55: { allowedUpdateStatuses: ["ACTIVE", "LOCKED_WORM", "REVOKED", "DEGRADED_FALLBACK"] },
  f56: { allowedUpdateStatuses: ["ACTIVE", "SIGNED_CONFIRMED", "BLOCKED_UNSIGNED", "DEGRADED_FALLBACK"] },
  f57: { allowedUpdateStatuses: ["ACTIVE", "EXHAUSTED", "REFUNDED", "EXPIRED", "BLOCKED_OVER_REDEMPTION"] },
  f58: { allowedUpdateStatuses: ["ACTIVE", "SOFT_PREFER", "PAUSED", "ARCHIVED", "DEGRADED_FALLBACK"] },
  f59: {
    allowedUpdateStatuses: ["ACTIVE", "RINGING", "CONNECTED", "SLOT_BOOK_FALLBACK", "COMPLETED", "CANCELLED"],
  },
  f60: { allowedUpdateStatuses: ["ACTIVE", "REVOKED_TOKEN_KILLED", "PAUSED", "DEGRADED_FALLBACK"] },
  f61: { allowedUpdateStatuses: ["ACTIVE", "IN_TRANSIT", "REVERTED", "DEGRADED_FALLBACK"] },
  f62: { allowedUpdateStatuses: ["ACTIVE", "FROZEN", "ARCHIVED", "DEGRADED_FALLBACK"] },
  f63: { allowedUpdateStatuses: ["ACTIVE", "CHALLENGED", "BLOCKED", "ALLOWLISTED", "DEGRADED_FALLBACK"] },
  f64: { allowedUpdateStatuses: ["ACTIVE", "DELIVERED", "STALE", "DEGRADED_FALLBACK"] },
  f65: { allowedUpdateStatuses: ["ACTIVE", "QUEUED", "DELIVERED", "OPTED_OUT", "DEGRADED_FALLBACK"] },
  f66: { allowedUpdateStatuses: ["ACTIVE", "QUORUM_REACHED", "BOOKED", "CLOSED", "DEGRADED_FALLBACK"] },
  f67: { allowedUpdateStatuses: ["ACTIVE", "PAUSED", "CIRCUIT_OPEN", "DEGRADED_FALLBACK"] },
  f68: { allowedUpdateStatuses: ["ACTIVE", "PUBLISHED", "ARCHIVED", "DEGRADED_FALLBACK"] },
  f69: { allowedUpdateStatuses: ["ACTIVE", "APPROVED", "EXECUTED", "REVOKED", "DEGRADED_FALLBACK"] },
  f70: { allowedUpdateStatuses: ["ACTIVE", "PENDING_DNS", "SUSPENDED", "DEGRADED_FALLBACK"] },
  f71: { allowedUpdateStatuses: ["ACTIVE", "MIGRATING", "LOCKED", "DEGRADED_FALLBACK"] },
  f72: { allowedUpdateStatuses: ["ACTIVE", "SOLD_OUT", "COMPLETED", "CANCELLED", "DEGRADED_FALLBACK"] },
  f73: { allowedUpdateStatuses: ["ACTIVE", "REASSIGNED", "COMPLETED", "CANCELLED", "DEGRADED_FALLBACK"] },
  f74: { allowedUpdateStatuses: ["ACTIVE", "FINALIZED", "CREDITED", "DISPUTED", "DEGRADED_FALLBACK"] },
  f75: { allowedUpdateStatuses: ["ACTIVE", "VERIFIED", "DEPLOYED", "REVOKED", "DEGRADED_FALLBACK"] },
  f76: { allowedUpdateStatuses: ["ACTIVE", "SYNCED", "STALE", "REVOKED", "DEGRADED_FALLBACK"] },
  f77: {
    allowedUpdateStatuses: ["ACTIVE", "VERIFIED", "LOGGED", "FALLBACK_SENT", "REVOKED", "DEGRADED_FALLBACK"],
  },
  f78: { allowedUpdateStatuses: ["ACTIVE", "VERIFIED", "COMPLETED", "ROLLED_BACK", "DEGRADED_FALLBACK"] },
  f79: { allowedUpdateStatuses: ["ACTIVE", "BENCHMARKING", "APPROVED", "QUARANTINED", "DEGRADED_FALLBACK"] },
  f80: { allowedUpdateStatuses: ["ACTIVE", "AWAITING_HITL", "EXECUTED", "ROLLED_BACK", "DEGRADED_FALLBACK"] },
};

function buildAlcalenDomainCreatePayload(featureKey: string, input: UiCrudCreateInput) {
  if (!Object.hasOwn(FEATURE_ADAPTERS, featureKey)) throw new Error("Unknown feature");
  return { ...input.config, name: input.name, status: input.status };
}

function resolveValidUpdateStatus(featureKey: string, requestedStatus: string): string {
  const status = requestedStatus
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, "_");
  if (!FEATURE_ADAPTERS[featureKey]?.allowedUpdateStatuses.includes(status)) {
    throw new Error("Invalid status for this feature");
  }
  return status;
}

function buildAlcalenDomainUpdatePayload(
  featureKey: string,
  input: UiCrudUpdateInput,
  expectedVersionOverride?: number
) {
  const expectedVersion = input.expectedVersion ?? expectedVersionOverride;
  if (!input.id || !expectedVersion || expectedVersion < 1 || !Number.isSafeInteger(expectedVersion)) {
    throw new Error("A saved record and its version are required");
  }
  return {
    ...input.config,
    id: input.id,
    expectedVersion,
    status: resolveValidUpdateStatus(featureKey, input.status),
    name: input.name,
  };
}

function decodeAlcalenPrismaPayloadJson(raw: Record<string, unknown>) {
  const config: unknown = typeof raw.payloadJson === "string" ? JSON.parse(raw.payloadJson) : raw.config;
  if (!config || typeof config !== "object" || Array.isArray(config))
    throw new Error("Invalid record payload");
  const name = raw.name ?? ("name" in config ? config.name : raw.id);
  if (typeof name !== "string") throw new Error("Invalid record name");
  return { config: config as Record<string, unknown>, name };
}

export {
  FEATURE_ADAPTERS,
  buildAlcalenDomainCreatePayload,
  buildAlcalenDomainUpdatePayload,
  decodeAlcalenPrismaPayloadJson,
  resolveValidUpdateStatus,
};
export type { AlcalenFeatureUiAdapter, UiCrudCreateInput, UiCrudUpdateInput };
