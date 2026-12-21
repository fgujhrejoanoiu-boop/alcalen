import { type AuthConfig, FeatureClient } from "./alcalen-crud";

const BATCH13_ENDPOINTS = {
  f61: "/api/v2/alcalen/travel-timezone-override",
  f62: "/api/v2/alcalen/rebac-subteams",
  f63: "/api/v2/alcalen/booking-shield",
  f64: "/api/v2/alcalen/ai-dossier-brief",
  f65: "/api/v2/alcalen/sms-whatsapp-reminders",
} as const;

type Batch13FeatureKey = keyof typeof BATCH13_ENDPOINTS;

export class AlcalenBatch13CrudClient extends FeatureClient<Batch13FeatureKey> {
  constructor(auth: AuthConfig, send?: typeof fetch) {
    super(BATCH13_ENDPOINTS, auth, send);
  }
}
export function createBatch13CrudClient(auth: AuthConfig, send?: typeof fetch) {
  return new AlcalenBatch13CrudClient(auth, send);
}
export { BATCH13_ENDPOINTS };
export type { Batch13FeatureKey };
export type {
  AuthConfig as Batch13AuthConfig,
  AuthMode as Batch13AuthMode,
  CreateInput as Batch13CreateInput,
  CrudAction as Batch13CrudAction,
  CrudErrorDetail as Batch13CrudErrorDetail,
  CrudListResult as Batch13CrudListResult,
  CrudRecord as Batch13CrudRecord,
  CrudState as Batch13CrudState,
  RequestOptions as Batch13RequestOptions,
  UpdateInput as Batch13UpdateInput,
} from "./alcalen-crud";
export {
  buildHeaders as buildBatch13Headers,
  CrudError as AlcalenBatch13CrudError,
  initialCrudState as INITIAL_BATCH13_CRUD_STATE,
  mapHttpError as mapBatch13HttpError,
  reduceCrudState as reduceBatch13CrudState,
} from "./alcalen-crud";
