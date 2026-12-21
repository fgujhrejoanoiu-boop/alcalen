import { type AuthConfig, FeatureClient } from "./alcalen-crud";

const BATCH4_ENDPOINTS = {
  f16: "/api/v2/alcalen/sdk-v1",
  f17: "/api/v2/alcalen/storage-partitioning",
  f18: "/api/v2/alcalen/e2ee-vault",
  f19: "/api/v2/alcalen/onboarding-importer",
  f20: "/api/v2/alcalen/billing-metering",
} as const;

type Batch4FeatureKey = keyof typeof BATCH4_ENDPOINTS;

export class AlcalenBatch4CrudClient extends FeatureClient<Batch4FeatureKey> {
  constructor(auth: AuthConfig, send?: typeof fetch) {
    super(BATCH4_ENDPOINTS, auth, send);
  }
}
export function createBatch4CrudClient(auth: AuthConfig, send?: typeof fetch) {
  return new AlcalenBatch4CrudClient(auth, send);
}
export { BATCH4_ENDPOINTS };
export type { Batch4FeatureKey };
export type {
  AuthConfig as Batch4AuthConfig,
  AuthMode as Batch4AuthMode,
  CreateInput as Batch4CreateInput,
  CrudAction as Batch4CrudAction,
  CrudErrorDetail as Batch4CrudErrorDetail,
  CrudListResult as Batch4CrudListResult,
  CrudRecord as Batch4CrudRecord,
  CrudState as Batch4CrudState,
  RequestOptions as Batch4RequestOptions,
  UpdateInput as Batch4UpdateInput,
} from "./alcalen-crud";
export {
  buildHeaders as buildBatch4Headers,
  CrudError as AlcalenBatch4CrudError,
  initialCrudState as INITIAL_BATCH4_CRUD_STATE,
  mapHttpError as mapBatch4HttpError,
  reduceCrudState as reduceBatch4CrudState,
} from "./alcalen-crud";
