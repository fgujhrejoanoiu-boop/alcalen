import {
  buildAlcalenDomainCreatePayload,
  buildAlcalenDomainUpdatePayload,
  decodeAlcalenPrismaPayloadJson,
} from "./alcalen-ui-domain-adapter";

const BATCH5_ENDPOINTS = {
  f21: "/api/v2/alcalen/edge-caching",
  f22: "/api/v2/alcalen/crdt-collab",
  f23: "/api/v2/alcalen/embedded-analytics",
  f24: "/api/v2/alcalen/pdf-export",
  f25: "/api/v2/alcalen/feature-flags",
} as const;

type Batch5FeatureKey = keyof typeof BATCH5_ENDPOINTS;
type Batch5AuthMode = "session" | "bearer" | "apiKey";

interface Batch5AuthConfig {
  mode: Batch5AuthMode;
  credential?: string;
}

interface Batch5CrudRecord {
  id: string;
  name: string;
  status: string;
  version: number;
  config: Record<string, unknown>;
  createdAt?: string;
  updatedAt?: string;
}

interface Batch5CrudErrorDetail {
  status: number;
  code: string;
  message: string;
  retryable: boolean;
}

class AlcalenBatch5CrudError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryable: boolean;

  constructor(detail: Batch5CrudErrorDetail) {
    super(detail.message);
    this.name = "AlcalenBatch5CrudError";
    this.status = detail.status;
    this.code = detail.code;
    this.retryable = detail.retryable;
  }
}

interface Batch5CrudState {
  items: Batch5CrudRecord[];
  loading: boolean;
  mutating: boolean;
  degradedActive: boolean;
  degradedMessage: string;
  errorMessage: string | null;
  retryLabel: string;
}

interface Batch5CreateInput {
  name: string;
  status: string;
  config: Record<string, unknown>;
}

interface Batch5UpdateInput {
  id: string;
  name: string;
  status: string;
  config: Record<string, unknown>;
  expectedVersion?: number;
}

interface Batch5RequestOptions {
  idempotencyKey?: string;
  expectedVersion?: number;
}

interface Batch5CrudListResult {
  items: Batch5CrudRecord[];
  degradedActive: boolean;
  degradedMessage: string;
}

type Batch5CrudAction =
  | { type: "LOAD_START" }
  | { type: "LOAD_SUCCESS"; items: Batch5CrudRecord[]; degradedActive?: boolean; degradedMessage?: string }
  | { type: "LOAD_ERROR"; message: string; retryLabel?: string }
  | { type: "MUTATE_START" }
  | { type: "MUTATE_UPSERT_SUCCESS"; record: Batch5CrudRecord }
  | { type: "MUTATE_DELETE_SUCCESS"; id: string }
  | { type: "MUTATE_ERROR"; message: string; retryLabel?: string }
  | { type: "CLEAR_ERROR" };

const INITIAL_BATCH5_CRUD_STATE: Batch5CrudState = {
  items: [],
  loading: false,
  mutating: false,
  degradedActive: false,
  degradedMessage: "",
  errorMessage: null,
  retryLabel: "Retry",
};

function upsertBatch5Record(items: Batch5CrudRecord[], record: Batch5CrudRecord): Batch5CrudRecord[] {
  const index = items.findIndex((item) => item.id === record.id);
  if (index === -1) {
    return [record, ...items];
  }
  return items.map((item, idx) => (idx === index ? record : item));
}

function reduceBatch5CrudState(state: Batch5CrudState, action: Batch5CrudAction): Batch5CrudState {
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
        items: upsertBatch5Record(state.items, action.record),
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

function mapBatch5HttpError(status: number, serverMessage?: string): Batch5CrudErrorDetail {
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

function buildBatch5Headers(auth: Batch5AuthConfig, idempotencyKey?: string): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    "Content-Type": "application/json",
  };
  const trimmedKey = idempotencyKey?.trim() ?? "";
  if (trimmedKey.length > 0) {
    headers["Idempotency-Key"] = trimmedKey;
  }
  const credential = auth.credential?.trim() ?? "";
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

function normalizeBatch5Record(raw: unknown): Batch5CrudRecord | null {
  if (!isObjectRecord(raw)) {
    return null;
  }
  const id = typeof raw.id === "string" ? raw.id : String(raw.id ?? "");
  if (id.length === 0) {
    return null;
  }
  const decoded = decodeAlcalenPrismaPayloadJson(raw);
  const name = decoded.name;
  const status = typeof raw.status === "string" ? raw.status : "active";
  const version = typeof raw.version === "number" && Number.isFinite(raw.version) ? raw.version : 1;
  const config = decoded.config;
  const createdAt = typeof raw.createdAt === "string" ? raw.createdAt : undefined;
  const updatedAt = typeof raw.updatedAt === "string" ? raw.updatedAt : undefined;
  return { id, name, status, version, config, createdAt, updatedAt };
}

async function readJsonSafe(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text.trim().length === 0) {
    return null;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { message: text };
  }
}

function extractErrorMessage(payload: unknown): string | undefined {
  if (!isObjectRecord(payload)) {
    return undefined;
  }
  if (typeof payload.message === "string") {
    return payload.message;
  }
  if (isObjectRecord(payload.error) && typeof payload.error.message === "string") {
    return payload.error.message;
  }
  return undefined;
}

function parseListPayload(payload: unknown): Batch5CrudListResult {
  if (Array.isArray(payload)) {
    const items = payload
      .map(normalizeBatch5Record)
      .filter((item): item is Batch5CrudRecord => item !== null);
    return { items, degradedActive: false, degradedMessage: "" };
  }
  if (!isObjectRecord(payload)) {
    return { items: [], degradedActive: false, degradedMessage: "" };
  }
  let rawList: unknown[] = [];
  if (Array.isArray(payload.data)) {
    rawList = payload.data;
  } else if (Array.isArray(payload.items)) {
    rawList = payload.items;
  }
  const items = rawList.map(normalizeBatch5Record).filter((item): item is Batch5CrudRecord => item !== null);
  const degradedActive = Boolean(payload.degraded);
  const degradedMessage = typeof payload.degradedMessage === "string" ? payload.degradedMessage : "";
  return { items, degradedActive, degradedMessage };
}

function parseSinglePayload(
  payload: unknown,
  fallback: Batch5CreateInput,
  fallbackId?: string
): Batch5CrudRecord {
  const candidate = isObjectRecord(payload) ? (payload.data ?? payload.item ?? payload) : payload;
  const normalized = normalizeBatch5Record(candidate);
  if (normalized) {
    return normalized;
  }
  return {
    id: fallbackId ?? "created",
    name: fallback.name,
    status: fallback.status,
    version: 1,
    config: fallback.config,
  };
}

class AlcalenBatch5CrudClient {
  private readonly auth: Batch5AuthConfig;
  private readonly fetchImpl: typeof fetch;

  constructor(auth: Batch5AuthConfig, fetchImpl: typeof fetch = globalThis.fetch) {
    this.auth = auth;
    this.fetchImpl = fetchImpl;
  }

  async list(feature: Batch5FeatureKey): Promise<Batch5CrudListResult> {
    const response = await this.fetchImpl(BATCH5_ENDPOINTS[feature], {
      method: "GET",
      headers: buildBatch5Headers(this.auth),
      credentials: "same-origin",
    });
    const payload = await readJsonSafe(response);
    if (!response.ok) {
      throw new AlcalenBatch5CrudError(mapBatch5HttpError(response.status, extractErrorMessage(payload)));
    }
    return parseListPayload(payload);
  }

  async create(
    feature: Batch5FeatureKey,
    input: Batch5CreateInput,
    options?: Batch5RequestOptions
  ): Promise<Batch5CrudRecord> {
    const response = await this.fetchImpl(BATCH5_ENDPOINTS[feature], {
      method: "POST",
      headers: buildBatch5Headers(this.auth, options?.idempotencyKey),
      credentials: "same-origin",
      body: JSON.stringify(buildAlcalenDomainCreatePayload(feature, input)),
    });
    const payload = await readJsonSafe(response);
    if (!response.ok) {
      throw new AlcalenBatch5CrudError(mapBatch5HttpError(response.status, extractErrorMessage(payload)));
    }
    return parseSinglePayload(payload, input);
  }

  async update(
    feature: Batch5FeatureKey,
    input: Batch5UpdateInput,
    options?: Batch5RequestOptions
  ): Promise<Batch5CrudRecord> {
    const url = `${BATCH5_ENDPOINTS[feature]}/${encodeURIComponent(input.id)}`;
    const expectedVersion = input.expectedVersion ?? options?.expectedVersion;
    const bodyPayload = buildAlcalenDomainUpdatePayload(feature, input, expectedVersion);
    const response = await this.fetchImpl(url, {
      method: "PATCH",
      headers: buildBatch5Headers(this.auth, options?.idempotencyKey),
      credentials: "same-origin",
      body: JSON.stringify(bodyPayload),
    });
    const payload = await readJsonSafe(response);
    if (!response.ok) {
      throw new AlcalenBatch5CrudError(mapBatch5HttpError(response.status, extractErrorMessage(payload)));
    }
    return parseSinglePayload(payload, input, input.id);
  }

  async remove(feature: Batch5FeatureKey, id: string, options?: Batch5RequestOptions): Promise<void> {
    const baseUrl = `${BATCH5_ENDPOINTS[feature]}/${encodeURIComponent(id)}`;
    const url =
      typeof options?.expectedVersion === "number"
        ? `${baseUrl}?expectedVersion=${encodeURIComponent(String(options.expectedVersion))}`
        : baseUrl;
    const response = await this.fetchImpl(url, {
      method: "DELETE",
      headers: buildBatch5Headers(this.auth, options?.idempotencyKey),
      credentials: "same-origin",
    });
    if (!response.ok) {
      const payload = await readJsonSafe(response);
      throw new AlcalenBatch5CrudError(mapBatch5HttpError(response.status, extractErrorMessage(payload)));
    }
  }
}

function createBatch5CrudClient(auth: Batch5AuthConfig, fetchImpl?: typeof fetch): AlcalenBatch5CrudClient {
  return new AlcalenBatch5CrudClient(auth, fetchImpl);
}

export {
  AlcalenBatch5CrudClient,
  AlcalenBatch5CrudError,
  BATCH5_ENDPOINTS,
  INITIAL_BATCH5_CRUD_STATE,
  buildBatch5Headers,
  createBatch5CrudClient,
  mapBatch5HttpError,
  reduceBatch5CrudState,
};
export type {
  Batch5AuthConfig,
  Batch5AuthMode,
  Batch5CreateInput,
  Batch5CrudAction,
  Batch5CrudErrorDetail,
  Batch5CrudListResult,
  Batch5CrudRecord,
  Batch5CrudState,
  Batch5FeatureKey,
  Batch5RequestOptions,
  Batch5UpdateInput,
};
