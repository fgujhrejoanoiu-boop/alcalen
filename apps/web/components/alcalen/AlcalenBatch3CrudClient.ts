import { type AuthConfig, FeatureClient } from "./alcalen-crud";

const BATCH3_ENDPOINTS = {
  f11: "/api/v2/alcalen/telemetry-metering",
  f12: "/api/v2/alcalen/mcp-gateway",
  f13: "/api/v2/alcalen/cloudevents-bridge",
  f14: "/api/v2/alcalen/hybrid-search",
  f15: "/api/v2/alcalen/ci-quality-suite",
} as const;

type Batch3FeatureKey = keyof typeof BATCH3_ENDPOINTS;

export class AlcalenBatch3CrudClient extends FeatureClient<Batch3FeatureKey> {
  constructor(auth: AuthConfig, send?: typeof fetch) {
    super(BATCH3_ENDPOINTS, auth, send);
  }
}
export function createBatch3CrudClient(auth: AuthConfig, send?: typeof fetch) {
  return new AlcalenBatch3CrudClient(auth, send);
}
export { BATCH3_ENDPOINTS };
export type { Batch3FeatureKey };
export type {
  AuthConfig as Batch3AuthConfig,
  AuthMode as Batch3AuthMode,
  CreateInput as Batch3CreateInput,
  CrudAction as Batch3CrudAction,
  CrudErrorDetail as Batch3CrudErrorDetail,
  CrudListResult as Batch3CrudListResult,
  CrudRecord as Batch3CrudRecord,
  CrudState as Batch3CrudState,
  RequestOptions as Batch3RequestOptions,
  UpdateInput as Batch3UpdateInput,
} from "./alcalen-crud";
export {
  buildHeaders as buildBatch3Headers,
  CrudError as AlcalenBatch3CrudError,
  initialCrudState as INITIAL_BATCH3_CRUD_STATE,
  mapHttpError as mapBatch3HttpError,
  reduceCrudState as reduceBatch3CrudState,
} from "./alcalen-crud";
