import { type AuthConfig, FeatureClient } from "./alcalen-crud";

const BATCH10_ENDPOINTS = {
  f46: "/api/v2/alcalen/calendar-sync-engine",
  f47: "/api/v2/alcalen/resource-booking",
  f48: "/api/v2/alcalen/no-show-card-hold",
  f49: "/api/v2/alcalen/invoice-ninja-handoff",
  f50: "/api/v2/alcalen/livekit-video-room",
} as const;

type Batch10FeatureKey = keyof typeof BATCH10_ENDPOINTS;

export class AlcalenBatch10CrudClient extends FeatureClient<Batch10FeatureKey> {
  constructor(auth: AuthConfig, send?: typeof fetch) {
    super(BATCH10_ENDPOINTS, auth, send);
  }
}
export function createBatch10CrudClient(auth: AuthConfig, send?: typeof fetch) {
  return new AlcalenBatch10CrudClient(auth, send);
}
export { BATCH10_ENDPOINTS };
export type { Batch10FeatureKey };
export type {
  AuthConfig as Batch10AuthConfig,
  AuthMode as Batch10AuthMode,
  CreateInput as Batch10CreateInput,
  CrudAction as Batch10CrudAction,
  CrudErrorDetail as Batch10CrudErrorDetail,
  CrudListResult as Batch10CrudListResult,
  CrudRecord as Batch10CrudRecord,
  CrudState as Batch10CrudState,
  RequestOptions as Batch10RequestOptions,
  UpdateInput as Batch10UpdateInput,
} from "./alcalen-crud";
export {
  buildHeaders as buildBatch10Headers,
  CrudError as AlcalenBatch10CrudError,
  initialCrudState as INITIAL_BATCH10_CRUD_STATE,
  mapHttpError as mapBatch10HttpError,
  reduceCrudState as reduceBatch10CrudState,
} from "./alcalen-crud";
