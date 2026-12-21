import { type AuthConfig, FeatureClient } from "./alcalen-crud";

const BATCH9_ENDPOINTS = {
  f41: "/api/v2/alcalen/instant-concierge",
  f42: "/api/v2/alcalen/territory-router",
  f43: "/api/v2/alcalen/weighted-round-robin",
  f44: "/api/v2/alcalen/interview-loop-solver",
  f45: "/api/v2/alcalen/atoms-sdk-v2",
} as const;

type Batch9FeatureKey = keyof typeof BATCH9_ENDPOINTS;

export class AlcalenBatch9CrudClient extends FeatureClient<Batch9FeatureKey> {
  constructor(auth: AuthConfig, send?: typeof fetch) {
    super(BATCH9_ENDPOINTS, auth, send);
  }
}
export function createBatch9CrudClient(auth: AuthConfig, send?: typeof fetch) {
  return new AlcalenBatch9CrudClient(auth, send);
}
export { BATCH9_ENDPOINTS };
export type { Batch9FeatureKey };
export type {
  AuthConfig as Batch9AuthConfig,
  AuthMode as Batch9AuthMode,
  CreateInput as Batch9CreateInput,
  CrudAction as Batch9CrudAction,
  CrudErrorDetail as Batch9CrudErrorDetail,
  CrudListResult as Batch9CrudListResult,
  CrudRecord as Batch9CrudRecord,
  CrudState as Batch9CrudState,
  RequestOptions as Batch9RequestOptions,
  UpdateInput as Batch9UpdateInput,
} from "./alcalen-crud";
export {
  buildHeaders as buildBatch9Headers,
  CrudError as AlcalenBatch9CrudError,
  initialCrudState as INITIAL_BATCH9_CRUD_STATE,
  mapHttpError as mapBatch9HttpError,
  reduceCrudState as reduceBatch9CrudState,
} from "./alcalen-crud";
