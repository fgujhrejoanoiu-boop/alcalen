import { type AuthConfig, FeatureClient } from "./alcalen-crud";

const BATCH5_ENDPOINTS = {
  f21: "/api/v2/alcalen/edge-caching",
  f22: "/api/v2/alcalen/crdt-collab",
  f23: "/api/v2/alcalen/embedded-analytics",
  f24: "/api/v2/alcalen/pdf-export",
  f25: "/api/v2/alcalen/feature-flags",
} as const;

type Batch5FeatureKey = keyof typeof BATCH5_ENDPOINTS;

export class AlcalenBatch5CrudClient extends FeatureClient<Batch5FeatureKey> {
  constructor(auth: AuthConfig, send?: typeof fetch) {
    super(BATCH5_ENDPOINTS, auth, send);
  }
}
export function createBatch5CrudClient(auth: AuthConfig, send?: typeof fetch) {
  return new AlcalenBatch5CrudClient(auth, send);
}
export { BATCH5_ENDPOINTS };
export type { Batch5FeatureKey };
export type {
  AuthConfig as Batch5AuthConfig,
  AuthMode as Batch5AuthMode,
  CreateInput as Batch5CreateInput,
  CrudAction as Batch5CrudAction,
  CrudErrorDetail as Batch5CrudErrorDetail,
  CrudListResult as Batch5CrudListResult,
  CrudRecord as Batch5CrudRecord,
  CrudState as Batch5CrudState,
  RequestOptions as Batch5RequestOptions,
  UpdateInput as Batch5UpdateInput,
} from "./alcalen-crud";
export {
  buildHeaders as buildBatch5Headers,
  CrudError as AlcalenBatch5CrudError,
  initialCrudState as INITIAL_BATCH5_CRUD_STATE,
  mapHttpError as mapBatch5HttpError,
  reduceCrudState as reduceBatch5CrudState,
} from "./alcalen-crud";
