import { type AuthConfig, FeatureClient } from "./alcalen-crud";

const BATCH8_ENDPOINTS = {
  f36: "/api/v2/alcalen/multi-region",
  f37: "/api/v2/alcalen/federation-marketplace",
  f38: "/api/v2/alcalen/web-shell-session",
  f39: "/api/v2/alcalen/desktop-sync",
  f40: "/api/v2/alcalen/platform-integration",
} as const;

type Batch8FeatureKey = keyof typeof BATCH8_ENDPOINTS;

export class AlcalenBatch8CrudClient extends FeatureClient<Batch8FeatureKey> {
  constructor(auth: AuthConfig, send?: typeof fetch) {
    super(BATCH8_ENDPOINTS, auth, send);
  }
}
export function createBatch8CrudClient(auth: AuthConfig, send?: typeof fetch) {
  return new AlcalenBatch8CrudClient(auth, send);
}
export { BATCH8_ENDPOINTS };
export type { Batch8FeatureKey };
export type {
  AuthConfig as Batch8AuthConfig,
  AuthMode as Batch8AuthMode,
  CreateInput as Batch8CreateInput,
  CrudAction as Batch8CrudAction,
  CrudErrorDetail as Batch8CrudErrorDetail,
  CrudListResult as Batch8CrudListResult,
  CrudRecord as Batch8CrudRecord,
  CrudState as Batch8CrudState,
  RequestOptions as Batch8RequestOptions,
  UpdateInput as Batch8UpdateInput,
} from "./alcalen-crud";
export {
  buildHeaders as buildBatch8Headers,
  CrudError as AlcalenBatch8CrudError,
  initialCrudState as INITIAL_BATCH8_CRUD_STATE,
  mapHttpError as mapBatch8HttpError,
  reduceCrudState as reduceBatch8CrudState,
} from "./alcalen-crud";
