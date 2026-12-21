import {
  type AuthConfig,
  buildHeaders,
  type CreateInput,
  CrudTransport,
  initialCrudState,
  mapHttpError,
  reduceCrudState,
} from "./alcalen-crud";
import {
  buildAlcalenDomainCreatePayload,
  buildAlcalenDomainUpdatePayload,
} from "./alcalen-ui-domain-adapter";

const BATCH2_ENDPOINT_TO_KEY: Record<string, string> = {
  "/api/v2/alcalen/ai-rescheduler": "f06",
  "/api/v2/alcalen/ai-natural-language-rescheduler": "f06",
  "/api/v2/alcalen/embeddable-sdk": "f07",
  "/api/v2/alcalen/embeddable-white-label-booking-sdk": "f07",
  "/api/v2/alcalen/two-way-mesh": "f08",
  "/api/v2/alcalen/two-way-google-outlook-caldav-mesh": "f08",
  "/api/v2/alcalen/rebac": "f09",
  "/api/v2/alcalen/r22-authzed-rebac-tenant-isolation": "f09",
  "/api/v2/alcalen/ai-router": "f10",
  "/api/v2/alcalen/r38-unified-ai-router-dlp-guardrails": "f10",
};

function config(token?: string): AuthConfig {
  const credential = token?.trim();
  if (!credential) return { mode: "session" };
  return { mode: /^(cal_|alc_)/.test(credential) ? "apiKey" : "bearer", credential };
}
function client(endpoint: string, token?: string) {
  if (!Object.hasOwn(BATCH2_ENDPOINT_TO_KEY, endpoint)) throw new Error("Unknown Alcalen endpoint");
  return new CrudTransport(config(token));
}
export interface AlcalenCrudMutationInput extends CreateInput {
  id?: string;
  expectedVersion?: number;
  idempotencyKey?: string;
}
export function buildAuthHeaders(token?: string) {
  return buildHeaders(config(token));
}
export async function fetchCrudList(endpoint: string, token?: string) {
  return client(endpoint, token).list(endpoint);
}
export async function mutateCrudRecord(endpoint: string, input: AlcalenCrudMutationInput, token?: string) {
  const transport = client(endpoint, token);
  const feature = BATCH2_ENDPOINT_TO_KEY[endpoint];
  if (input.id)
    return transport.save(
      endpoint,
      "PATCH",
      buildAlcalenDomainUpdatePayload(feature, { ...input, id: input.id })
    );
  return transport.save(endpoint, "POST", buildAlcalenDomainCreatePayload(feature, input), {
    idempotencyKey: input.idempotencyKey,
  });
}
export async function deleteCrudRecord(
  endpoint: string,
  id: string,
  token?: string,
  expectedVersion?: number
) {
  return client(endpoint, token).remove(endpoint, id, { expectedVersion });
}

export type {
  CrudAction as AlcalenCrudAction,
  CrudErrorDetail as AlcalenCrudError,
  CrudListResult as AlcalenCrudListResult,
  CrudRecord as AlcalenCrudRecord,
  CrudState as AlcalenCrudState,
} from "./alcalen-crud";
export { initialCrudState as INITIAL_CRUD_STATE, mapHttpError as mapCrudHttpError, reduceCrudState };
