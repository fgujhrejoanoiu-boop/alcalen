import { type AuthConfig, FeatureClient } from "./alcalen-crud";

const BATCH7_ENDPOINTS = {
  f31: "/api/v2/alcalen/sovereign-deploy",
  f32: "/api/v2/alcalen/plugin-runtime",
  f33: "/api/v2/alcalen/i18n-compliance",
  f34: "/api/v2/alcalen/offline-pwa",
  f35: "/api/v2/alcalen/autonomous-agent-v2",
} as const;

type Batch7FeatureKey = keyof typeof BATCH7_ENDPOINTS;

export class AlcalenBatch7CrudClient extends FeatureClient<Batch7FeatureKey> {
  constructor(auth: AuthConfig, send?: typeof fetch) {
    super(BATCH7_ENDPOINTS, auth, send);
  }
}
export function createBatch7CrudClient(auth: AuthConfig, send?: typeof fetch) {
  return new AlcalenBatch7CrudClient(auth, send);
}
export { BATCH7_ENDPOINTS };
export type { Batch7FeatureKey };
export type {
  AuthConfig as Batch7AuthConfig,
  AuthMode as Batch7AuthMode,
  CreateInput as Batch7CreateInput,
  CrudAction as Batch7CrudAction,
  CrudErrorDetail as Batch7CrudErrorDetail,
  CrudListResult as Batch7CrudListResult,
  CrudRecord as Batch7CrudRecord,
  CrudState as Batch7CrudState,
  RequestOptions as Batch7RequestOptions,
  UpdateInput as Batch7UpdateInput,
} from "./alcalen-crud";
export {
  buildHeaders as buildBatch7Headers,
  CrudError as AlcalenBatch7CrudError,
  initialCrudState as INITIAL_BATCH7_CRUD_STATE,
  mapHttpError as mapBatch7HttpError,
  reduceCrudState as reduceBatch7CrudState,
} from "./alcalen-crud";
