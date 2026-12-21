import { type AuthConfig, FeatureClient } from "./alcalen-crud";

const BATCH14_ENDPOINTS = {
  f66: "/api/v2/alcalen/collective-poll",
  f67: "/api/v2/alcalen/workflow-triggers",
  f68: "/api/v2/alcalen/conversion-noshow-bi",
  f69: "/api/v2/alcalen/agentic-scheduling-mcp",
  f70: "/api/v2/alcalen/custom-domain-mailer",
} as const;

type Batch14FeatureKey = keyof typeof BATCH14_ENDPOINTS;

export class AlcalenBatch14CrudClient extends FeatureClient<Batch14FeatureKey> {
  constructor(auth: AuthConfig, send?: typeof fetch) {
    super(BATCH14_ENDPOINTS, auth, send);
  }
}
export function createBatch14CrudClient(auth: AuthConfig, send?: typeof fetch) {
  return new AlcalenBatch14CrudClient(auth, send);
}
export { BATCH14_ENDPOINTS };
export type { Batch14FeatureKey };
export type {
  AuthConfig as Batch14AuthConfig,
  AuthMode as Batch14AuthMode,
  CreateInput as Batch14CreateInput,
  CrudAction as Batch14CrudAction,
  CrudErrorDetail as Batch14CrudErrorDetail,
  CrudListResult as Batch14CrudListResult,
  CrudRecord as Batch14CrudRecord,
  CrudState as Batch14CrudState,
  RequestOptions as Batch14RequestOptions,
  UpdateInput as Batch14UpdateInput,
} from "./alcalen-crud";
export {
  buildHeaders as buildBatch14Headers,
  CrudError as AlcalenBatch14CrudError,
  initialCrudState as INITIAL_BATCH14_CRUD_STATE,
  mapHttpError as mapBatch14HttpError,
  reduceCrudState as reduceBatch14CrudState,
} from "./alcalen-crud";
