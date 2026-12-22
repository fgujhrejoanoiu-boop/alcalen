import {
  buildAlcalenDomainCreatePayload,
  buildAlcalenDomainUpdatePayload,
  decodeAlcalenPrismaPayloadJson,
} from "./alcalen-ui-domain-adapter";

type AuthMode = "session" | "bearer" | "apiKey";

interface AuthConfig {
  mode: AuthMode;
  credential?: string;
  tenantId?: string;
}

interface CrudRecord {
  id: string;
  name: string;
  status: string;
  version: number;
  config: Record<string, unknown>;
  createdAt?: string;
  updatedAt?: string;
}

interface CrudErrorDetail {
  status: number;
  code: string;
  message: string;
  retryable: boolean;
}

class CrudError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryable: boolean;

  constructor(detail: CrudErrorDetail) {
    super(detail.message);
    this.name = "CrudError";
    this.status = detail.status;
    this.code = detail.code;
    this.retryable = detail.retryable;
  }
}

interface CrudState {
  items: CrudRecord[];
  loading: boolean;
  mutating: boolean;
  degradedActive: boolean;
  degradedMessage: string;
  errorMessage: string | null;
  retryLabel: string;
}

interface CreateInput {
  name: string;
  status: string;
  config: Record<string, unknown>;
}

interface UpdateInput {
  id: string;
  name: string;
  status: string;
  config: Record<string, unknown>;
  expectedVersion?: number;
}

interface RequestOptions {
  idempotencyKey?: string;
  expectedVersion?: number;
}

interface CrudListResult {
  items: CrudRecord[];
  degradedActive: boolean;
  degradedMessage: string;
}

type CrudAction =
  | { type: "LOAD_START" }
  | { type: "LOAD_SUCCESS"; items: CrudRecord[]; degradedActive?: boolean; degradedMessage?: string }
  | { type: "LOAD_ERROR"; message: string; retryLabel?: string }
  | { type: "MUTATE_START" }
  | { type: "MUTATE_UPSERT_SUCCESS"; record: CrudRecord }
  | { type: "MUTATE_DELETE_SUCCESS"; id: string }
  | { type: "MUTATE_ERROR"; message: string; retryLabel?: string }
  | { type: "CLEAR_ERROR" };

const initialCrudState: CrudState = {
  items: [],
  loading: false,
  mutating: false,
  degradedActive: false,
  degradedMessage: "",
  errorMessage: null,
  retryLabel: "Retry",
};

function upsertRecord(items: CrudRecord[], record: CrudRecord): CrudRecord[] {
  const index = items.findIndex((item) => item.id === record.id);
  if (index === -1) {
    return [record, ...items];
  }
  return items.map((item, idx) => (idx === index ? record : item));
}

function reduceCrudState(state: CrudState, action: CrudAction): CrudState {
  switch (action.type) {
    case "LOAD_START":
      return { ...state, loading: true, errorMessage: null };
    case "LOAD_SUCCESS":
      return {
        ...state,
        items: action.items,
        loading: false,
        degradedActive: Boolean(action.degradedActive),
        degradedMessage: action.degradedMessage ?? "",
        errorMessage: null,
      };
    case "LOAD_ERROR":
      return {
        ...state,
        loading: false,
        errorMessage: action.message,
        retryLabel: action.retryLabel ?? "Retry",
      };
    case "MUTATE_START":
      return { ...state, mutating: true, errorMessage: null };
    case "MUTATE_UPSERT_SUCCESS":
      return {
        ...state,
        items: upsertRecord(state.items, action.record),
        mutating: false,
        errorMessage: null,
      };
    case "MUTATE_DELETE_SUCCESS":
      return {
        ...state,
        items: state.items.filter((item) => item.id !== action.id),
        mutating: false,
        errorMessage: null,
      };
    case "MUTATE_ERROR":
      return {
        ...state,
        mutating: false,
        errorMessage: action.message,
        retryLabel: action.retryLabel ?? "Retry",
      };
    case "CLEAR_ERROR":
      return { ...state, errorMessage: null };
  }
}

function mapHttpError(status: number, serverMessage?: string): CrudErrorDetail {
  const detail = serverMessage?.trim();
  if (status === 400) {
    return {
      status,
      code: "BAD_REQUEST",
      message: detail || "Invalid request payload. Review the submitted fields and try again.",
      retryable: false,
    };
  }
  if (status === 401) {
    return {
      status,
      code: "UNAUTHORIZED",
      message: detail || "Authentication required. Sign in or provide a valid Bearer token or API key.",
      retryable: false,
    };
  }
  if (status === 403) {
    return {
      status,
      code: "FORBIDDEN",
      message: detail || "Access denied. Check your tenant permissions for this resource.",
      retryable: false,
    };
  }
  if (status === 409) {
    return {
      status,
      code: "CONFLICT",
      message: detail || "Version conflict detected. Refresh the panel and retry your change.",
      retryable: true,
    };
  }
  if (status === 429) {
    return {
      status,
      code: "RATE_LIMITED",
      message: detail || "Rate limit exceeded. Wait briefly before retrying.",
      retryable: true,
    };
  }
  if (status >= 500) {
    return {
      status,
      code: "SERVER_ERROR",
      message: detail || "Server error encountered. Please retry shortly.",
      retryable: true,
    };
  }
  return {
    status,
    code: "HTTP_ERROR",
    message: detail || `Request failed with status ${status}.`,
    retryable: false,
  };
}

function buildHeaders(auth: AuthConfig, idempotencyKey?: string): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    "Content-Type": "application/json",
  };
  if (auth.tenantId) headers["X-Tenant-Id"] = auth.tenantId;
  const trimmedKey = idempotencyKey?.trim() ?? "";
  if (trimmedKey.length > 0) {
    headers["Idempotency-Key"] = trimmedKey;
  }
  const credential = auth.credential?.trim() ?? "";
  if (auth.mode !== "session" && !credential) throw new Error("Missing authentication credential");
  if (auth.mode === "bearer" && credential.length > 0) {
    headers.Authorization = credential.toLowerCase().startsWith("bearer ")
      ? credential
      : `Bearer ${credential}`;
  } else if (auth.mode === "apiKey" && credential.length > 0) {
    headers["X-Api-Key"] = credential;
  }
  return headers;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function decodeRecord(raw: unknown): CrudRecord {
  if (
    !isObjectRecord(raw) ||
    typeof raw.id !== "string" ||
    !raw.id ||
    typeof raw.status !== "string" ||
    typeof raw.version !== "number" ||
    !Number.isSafeInteger(raw.version) ||
    raw.version < 1
  ) {
    throw new Error("Invalid Alcalen record");
  }
  return {
    id: raw.id,
    status: raw.status,
    version: raw.version,
    ...decodeAlcalenPrismaPayloadJson(raw),
    createdAt: typeof raw.createdAt === "string" ? raw.createdAt : undefined,
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : undefined,
  };
}

export class CrudTransport {
  constructor(
    private readonly auth: AuthConfig,
    private readonly send: typeof fetch = globalThis.fetch.bind(globalThis)
  ) {}
  private async request(
    url: string,
    method: string,
    body?: Record<string, unknown>,
    options?: RequestOptions
  ) {
    const key = options?.idempotencyKey ?? (method === "POST" ? crypto.randomUUID() : undefined);
    const response = await this.send(url, {
      method,
      headers: buildHeaders(this.auth, key),
      credentials: "same-origin",
      body: JSON.stringify(body),
    });
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const error = isObjectRecord(payload) ? payload.error : undefined;
      const message = isObjectRecord(error) && typeof error.message === "string" ? error.message : undefined;
      throw new CrudError(mapHttpError(response.status, message));
    }
    if (!isObjectRecord(payload)) throw new Error("Invalid Alcalen response");
    return payload;
  }
  async list(url: string): Promise<CrudListResult> {
    const payload = await this.request(url, "GET");
    if (!Array.isArray(payload.data)) throw new Error("Invalid Alcalen list response");
    const degradedActive = payload.degraded === true;
    const degradedMessage = typeof payload.degradedMessage === "string" ? payload.degradedMessage : "";
    return { items: payload.data.map(decodeRecord), degradedActive, degradedMessage };
  }
  async save(
    url: string,
    method: "PATCH" | "POST",
    input: Record<string, unknown>,
    options?: RequestOptions
  ) {
    const payload = await this.request(url, method, input, options);
    const record = decodeRecord(payload.data);
    if (method === "PATCH" && record.id !== input.id) throw new Error("Unexpected updated record");
    return record;
  }
  async remove(url: string, id: string, options?: RequestOptions) {
    if (!id) throw new Error("A record ID is required");
    const query = new URLSearchParams({ id });
    if (options?.expectedVersion !== undefined) query.set("expectedVersion", String(options.expectedVersion));
    const payload = await this.request(`${url}?${query}`, "DELETE", undefined, options);
    if (payload.deleted !== true || payload.id !== id) throw new Error("Missing deletion confirmation");
  }
}

export class FeatureClient<K extends string> {
  private readonly transport: CrudTransport;
  constructor(
    private readonly routes: Record<K, string>,
    auth: AuthConfig,
    send?: typeof fetch
  ) {
    this.transport = new CrudTransport(auth, send);
  }
  list(feature: K) {
    return this.transport.list(this.routes[feature]);
  }
  create(feature: K, input: CreateInput, options?: RequestOptions) {
    return this.transport.save(
      this.routes[feature],
      "POST",
      buildAlcalenDomainCreatePayload(feature, input),
      options
    );
  }
  update(feature: K, input: UpdateInput, options?: RequestOptions) {
    const payload = buildAlcalenDomainUpdatePayload(feature, input, options?.expectedVersion);
    return this.transport.save(this.routes[feature], "PATCH", payload, options);
  }
  remove(feature: K, id: string, options?: RequestOptions) {
    return this.transport.remove(this.routes[feature], id, options);
  }
}

export { CrudError, initialCrudState, buildHeaders, mapHttpError, reduceCrudState };
export type {
  AuthConfig,
  AuthMode,
  CreateInput,
  CrudAction,
  CrudErrorDetail,
  CrudListResult,
  CrudRecord,
  CrudState,
  RequestOptions,
  UpdateInput,
};
