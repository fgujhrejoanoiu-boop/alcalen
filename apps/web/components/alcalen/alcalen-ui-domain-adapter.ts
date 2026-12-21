import {
  type AlcalenFeatureUiAdapter,
  FEATURE_ADAPTERS,
} from "../../../api/v2/src/modules/alcalen/alcalen-feature-status";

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
