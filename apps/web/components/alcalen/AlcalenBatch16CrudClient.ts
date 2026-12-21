import type { CrudRecord } from "./alcalen-crud";
import { type AuthConfig, CrudTransport, type RequestOptions } from "./alcalen-crud";
export const BATCH16_ENDPOINTS = {
  "mobile-pwa-offline-host": "/api/v2/alcalen/mobile-pwa-offline-host",
  "post-meeting-outcome-capture": "/api/v2/alcalen/post-meeting-outcome-capture",
  "calendly-chilipiper-migrator": "/api/v2/alcalen/calendly-chilipiper-migrator",
  "open-weight-ai-model-registry": "/api/v2/alcalen/open-weight-ai-model-registry",
  "autonomous-nl-execution": "/api/v2/alcalen/autonomous-nl-execution",
} as const;

export type Batch16Slug = keyof typeof BATCH16_ENDPOINTS;

export interface Batch16MutationResponse {
  item: CrudRecord;
}
export interface Batch16DeleteResponse {
  deleted: boolean;
  id: string;
}
export class AlcalenBatch16CrudClient {
  private readonly transport: CrudTransport;
  constructor(auth: AuthConfig, send?: typeof fetch) {
    this.transport = new CrudTransport(auth, send);
  }
  list(slug: Batch16Slug) {
    return this.transport.list(BATCH16_ENDPOINTS[slug]);
  }
  async create(slug: Batch16Slug, input: Record<string, unknown>, options?: RequestOptions) {
    return { item: await this.transport.save(BATCH16_ENDPOINTS[slug], "POST", input, options) };
  }
  async update(slug: Batch16Slug, id: string, input: Record<string, unknown>, options?: RequestOptions) {
    const expectedVersion = input.expectedVersion ?? options?.expectedVersion;
    if (
      !id ||
      typeof expectedVersion !== "number" ||
      !Number.isSafeInteger(expectedVersion) ||
      expectedVersion < 1
    )
      throw new Error("A saved record and its version are required");
    return {
      item: await this.transport.save(
        BATCH16_ENDPOINTS[slug],
        "PATCH",
        { ...input, id, expectedVersion },
        options
      ),
    };
  }
  async remove(slug: Batch16Slug, id: string, options?: RequestOptions) {
    await this.transport.remove(BATCH16_ENDPOINTS[slug], id, options);
    return { deleted: true, id };
  }
}
export function createBatch16CrudClient(auth: AuthConfig, send?: typeof fetch) {
  return new AlcalenBatch16CrudClient(auth, send);
}

export type {
  AuthConfig as Batch16AuthConfig,
  AuthMode as Batch16AuthMode,
  CrudErrorDetail as Batch16ErrorDetail,
  CrudListResult as Batch16ListResponse,
  CrudRecord as Batch16StateRecord,
  RequestOptions as Batch16RequestOptions,
} from "./alcalen-crud";
export {
  buildHeaders as buildBatch16Headers,
  CrudError as Batch16ApiError,
  mapHttpError as mapBatch16HttpError,
} from "./alcalen-crud";
