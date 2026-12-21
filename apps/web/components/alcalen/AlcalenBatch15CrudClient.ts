import { type AuthConfig, FeatureClient } from "./alcalen-crud";

const BATCH15_ENDPOINTS = {
  f71: "/api/v2/alcalen/data-residency",
  f72: "/api/v2/alcalen/group-seating",
  f73: "/api/v2/alcalen/ooo-handoff",
  f74: "/api/v2/alcalen/fair-billing-meter",
  f75: "/api/v2/alcalen/air-gapped-enterprise-kit",
} as const;

type Batch15FeatureKey = keyof typeof BATCH15_ENDPOINTS;

export class AlcalenBatch15CrudClient extends FeatureClient<Batch15FeatureKey> {
  constructor(auth: AuthConfig, send?: typeof fetch) {
    super(BATCH15_ENDPOINTS, auth, send);
  }
}
export function createBatch15CrudClient(auth: AuthConfig, send?: typeof fetch) {
  return new AlcalenBatch15CrudClient(auth, send);
}
export { BATCH15_ENDPOINTS };
export type { Batch15FeatureKey };
export type {
  AuthConfig as Batch15AuthConfig,
  AuthMode as Batch15AuthMode,
  CreateInput as Batch15CreateInput,
  CrudAction as Batch15CrudAction,
  CrudErrorDetail as Batch15CrudErrorDetail,
  CrudListResult as Batch15CrudListResult,
  CrudRecord as Batch15CrudRecord,
  CrudState as Batch15CrudState,
  RequestOptions as Batch15RequestOptions,
  UpdateInput as Batch15UpdateInput,
} from "./alcalen-crud";
export {
  buildHeaders as buildBatch15Headers,
  CrudError as AlcalenBatch15CrudError,
  initialCrudState as INITIAL_BATCH15_CRUD_STATE,
  mapHttpError as mapBatch15HttpError,
  reduceCrudState as reduceBatch15CrudState,
} from "./alcalen-crud";
