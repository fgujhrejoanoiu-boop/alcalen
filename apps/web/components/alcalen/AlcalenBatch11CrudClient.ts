import { type AuthConfig, FeatureClient } from "./alcalen-crud";

const BATCH11_ENDPOINTS = {
  f51: "/api/v2/alcalen/email-edge-negotiator",
  f52: "/api/v2/alcalen/attribution-utm-capture",
  f53: "/api/v2/alcalen/dynamic-calendar-overlay",
  f54: "/api/v2/alcalen/smart-waitlist-backfill",
  f55: "/api/v2/alcalen/hipaa-zero-pii-masking",
} as const;

type Batch11FeatureKey = keyof typeof BATCH11_ENDPOINTS;

export class AlcalenBatch11CrudClient extends FeatureClient<Batch11FeatureKey> {
  constructor(auth: AuthConfig, send?: typeof fetch) {
    super(BATCH11_ENDPOINTS, auth, send);
  }
}
export function createBatch11CrudClient(auth: AuthConfig, send?: typeof fetch) {
  return new AlcalenBatch11CrudClient(auth, send);
}
export { BATCH11_ENDPOINTS };
export type { Batch11FeatureKey };
export type {
  AuthConfig as Batch11AuthConfig,
  AuthMode as Batch11AuthMode,
  CreateInput as Batch11CreateInput,
  CrudAction as Batch11CrudAction,
  CrudErrorDetail as Batch11CrudErrorDetail,
  CrudListResult as Batch11CrudListResult,
  CrudRecord as Batch11CrudRecord,
  CrudState as Batch11CrudState,
  RequestOptions as Batch11RequestOptions,
  UpdateInput as Batch11UpdateInput,
} from "./alcalen-crud";
export {
  buildHeaders as buildBatch11Headers,
  CrudError as AlcalenBatch11CrudError,
  initialCrudState as INITIAL_BATCH11_CRUD_STATE,
  mapHttpError as mapBatch11HttpError,
  reduceCrudState as reduceBatch11CrudState,
} from "./alcalen-crud";
