import { type AuthConfig, FeatureClient } from "./alcalen-crud";

const BATCH12_ENDPOINTS = {
  f56: "/api/v2/alcalen/pre-booking-nda-gate",
  f57: "/api/v2/alcalen/recurring-package-credits",
  f58: "/api/v2/alcalen/focus-time-clustering",
  f59: "/api/v2/alcalen/live-instant-call-queue",
  f60: "/api/v2/alcalen/exec-delegate-proxy",
} as const;

type Batch12FeatureKey = keyof typeof BATCH12_ENDPOINTS;

export class AlcalenBatch12CrudClient extends FeatureClient<Batch12FeatureKey> {
  constructor(auth: AuthConfig, send?: typeof fetch) {
    super(BATCH12_ENDPOINTS, auth, send);
  }
}
export function createBatch12CrudClient(auth: AuthConfig, send?: typeof fetch) {
  return new AlcalenBatch12CrudClient(auth, send);
}
export { BATCH12_ENDPOINTS };
export type { Batch12FeatureKey };
export type {
  AuthConfig as Batch12AuthConfig,
  AuthMode as Batch12AuthMode,
  CreateInput as Batch12CreateInput,
  CrudAction as Batch12CrudAction,
  CrudErrorDetail as Batch12CrudErrorDetail,
  CrudListResult as Batch12CrudListResult,
  CrudRecord as Batch12CrudRecord,
  CrudState as Batch12CrudState,
  RequestOptions as Batch12RequestOptions,
  UpdateInput as Batch12UpdateInput,
} from "./alcalen-crud";
export {
  buildHeaders as buildBatch12Headers,
  CrudError as AlcalenBatch12CrudError,
  initialCrudState as INITIAL_BATCH12_CRUD_STATE,
  mapHttpError as mapBatch12HttpError,
  reduceCrudState as reduceBatch12CrudState,
} from "./alcalen-crud";
