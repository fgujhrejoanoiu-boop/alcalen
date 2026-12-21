import { type AuthConfig, FeatureClient } from "./alcalen-crud";

const BATCH6_ENDPOINTS = {
  f26: "/api/v2/alcalen/email-edge",
  f27: "/api/v2/alcalen/sso-scim-audit",
  f28: "/api/v2/alcalen/lightrag-graph",
  f29: "/api/v2/alcalen/voice-tts",
  f30: "/api/v2/alcalen/neural-ocr",
} as const;

type Batch6FeatureKey = keyof typeof BATCH6_ENDPOINTS;

export class AlcalenBatch6CrudClient extends FeatureClient<Batch6FeatureKey> {
  constructor(auth: AuthConfig, send?: typeof fetch) {
    super(BATCH6_ENDPOINTS, auth, send);
  }
}
export function createBatch6CrudClient(auth: AuthConfig, send?: typeof fetch) {
  return new AlcalenBatch6CrudClient(auth, send);
}
export { BATCH6_ENDPOINTS };
export type { Batch6FeatureKey };
export type {
  AuthConfig as Batch6AuthConfig,
  AuthMode as Batch6AuthMode,
  CreateInput as Batch6CreateInput,
  CrudAction as Batch6CrudAction,
  CrudErrorDetail as Batch6CrudErrorDetail,
  CrudListResult as Batch6CrudListResult,
  CrudRecord as Batch6CrudRecord,
  CrudState as Batch6CrudState,
  RequestOptions as Batch6RequestOptions,
  UpdateInput as Batch6UpdateInput,
} from "./alcalen-crud";
export {
  buildHeaders as buildBatch6Headers,
  CrudError as AlcalenBatch6CrudError,
  initialCrudState as INITIAL_BATCH6_CRUD_STATE,
  mapHttpError as mapBatch6HttpError,
  reduceCrudState as reduceBatch6CrudState,
} from "./alcalen-crud";
