import {
  buildAlcalenDomainCreatePayload,
  buildAlcalenDomainUpdatePayload,
  decodeAlcalenPrismaPayloadJson,
} from "./alcalen-ui-domain-adapter";

const BATCH10_ENDPOINTS = {
  f46: "/api/v2/alcalen/calendar-sync-engine",
  f47: "/api/v2/alcalen/resource-booking",
  f48: "/api/v2/alcalen/no-show-card-hold",
  f49: "/api/v2/alcalen/invoice-ninja-handoff",
  f50: "/api/v2/alcalen/livekit-video-room",
} as const;

type Batch10FeatureKey = keyof typeof BATCH10_ENDPOINTS;
type Batch10AuthMode = "session" | "bearer" | "apiKey";

interface Batch10AuthConfig {
  mode: Batch10AuthMode;
  credential?: string;
}

interface Batch10CrudRecord {
  id: string;
  name: string;
  status: string;
  version: number;
  config: Record<string, unknown>;
  createdAt?: string;
  updatedAt?: string;
}

interface Batch10CrudErrorDetail {
  status: number;
  code: string;
  message: string;
  retryable: boolean;
}

class AlcalenBatch10CrudError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryable: boolean;

  constructor(detail: Batch10CrudErrorDetail) {
    super(detail.message);
    this.name = "AlcalenBatch10CrudError";
    this.status = detail.status;
    this.code = detail.code;
    this.retryable = detail.retryable;
  }
}

interface Batch10CrudState {
  items: Batch10CrudRecord[];
  loading: boolean;
  mutating: boolean;
  degradedActive: boolean;
  degradedMessage: string;
  errorMessage: string | null;
  retryLabel: string;
}

interface Batch10CreateInput {
  name: string;
  status: string;
  config: Record<string, unknown>;
}

interface Batch10UpdateInput {
  id: string;
  name: string;
  status: string;
  config: Record<string, unknown>;
  expectedVersion?: number;
}

interface Batch10RequestOptions {
  idempotencyKey?: string;
  expectedVersion?: number;
}

interface Batch10CrudListResult {
  items: Batch10CrudRecord[];
  degradedActive: boolean;
  degradedMessage: string;
}

type Batch10CrudAction =
  | { type: "LOAD_START" }
  | { type: "LOAD_SUCCESS"; items: Batch10CrudRecord[]; degradedActive?: boolean; degradedMessage?: string }
  | { type: "LOAD_ERROR"; message: string; retryLabel?: string }
  | { type: "MUTATE_START" }
  | { type: "MUTATE_UPSERT_SUCCESS"; record: Batch10CrudRecord }
  | { type: "MUTATE_DELETE_SUCCESS"; id: string }
  | { type: "MUTATE_ERROR"; message: string; retryLabel?: string }
  | { type: "CLEAR_ERROR" };

const INITIAL_BATCH10_CRUD_STATE: Batch10CrudState = {
  items: [],
  loading: false,
  mutating: false,
  degradedActive: false,
  degradedMessage: "",
  errorMessage: null,
  retryLabel: "Retry",
};

function upsertBatch10Record(items: Batch10CrudRecord[], record: Batch10CrudRecord): Batch10CrudRecord[] {
  const index = items.findIndex((item) => item.id === record.id);
  if (index === -1) {
    return [record, ...items];
  }
  return items.map((item, idx) => (idx === index ? record : item));
}

function reduceBatch10CrudState(state: Batch10CrudState, action: Batch10CrudAction): Batch10CrudState {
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
        items: upsertBatch10Record(state.items, action.record),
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

function mapBatch10HttpError(status: number, serverMessage?: string): Batch10CrudErrorDetail {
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

function buildBatch10Headers(auth: Batch10AuthConfig, idempotencyKey?: string): Record<string, string> {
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

function normalizeBatch10Record(raw: unknown): Batch10CrudRecord | null {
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

function parseListPayload(payload: unknown): Batch10CrudListResult {
  if (Array.isArray(payload)) {
    const items = payload
      .map(normalizeBatch10Record)
      .filter((item): item is Batch10CrudRecord => item !== null);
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
  const items = rawList
    .map(normalizeBatch10Record)
    .filter((item): item is Batch10CrudRecord => item !== null);
  const degradedActive = Boolean(payload.degraded);
  const degradedMessage = typeof payload.degradedMessage === "string" ? payload.degradedMessage : "";
  return { items, degradedActive, degradedMessage };
}

function parseSinglePayload(
  payload: unknown,
  fallback: Batch10CreateInput,
  fallbackId?: string
): Batch10CrudRecord {
  const candidate = isObjectRecord(payload) ? (payload.data ?? payload.item ?? payload) : payload;
  const normalized = normalizeBatch10Record(candidate);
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

class AlcalenBatch10CrudClient {
  private readonly auth: Batch10AuthConfig;
  private readonly fetchImpl: typeof fetch;

  constructor(auth: Batch10AuthConfig, fetchImpl: typeof fetch = globalThis.fetch) {
    this.auth = auth;
    this.fetchImpl = fetchImpl;
  }

  async list(feature: Batch10FeatureKey): Promise<Batch10CrudListResult> {
    const response = await this.fetchImpl(BATCH10_ENDPOINTS[feature], {
      method: "GET",
      headers: buildBatch10Headers(this.auth),
      credentials: "same-origin",
    });
    const payload = await readJsonSafe(response);
    if (!response.ok) {
      throw new AlcalenBatch10CrudError(mapBatch10HttpError(response.status, extractErrorMessage(payload)));
    }
    return parseListPayload(payload);
  }

  async create(
    feature: Batch10FeatureKey,
    input: Batch10CreateInput,
    options?: Batch10RequestOptions
  ): Promise<Batch10CrudRecord> {
    const response = await this.fetchImpl(BATCH10_ENDPOINTS[feature], {
      method: "POST",
      headers: buildBatch10Headers(this.auth, options?.idempotencyKey),
      credentials: "same-origin",
      body: JSON.stringify(buildAlcalenDomainCreatePayload(feature, input)),
    });
    const payload = await readJsonSafe(response);
    if (!response.ok) {
      throw new AlcalenBatch10CrudError(mapBatch10HttpError(response.status, extractErrorMessage(payload)));
    }
    return parseSinglePayload(payload, input);
  }

  async update(
    feature: Batch10FeatureKey,
    input: Batch10UpdateInput,
    options?: Batch10RequestOptions
  ): Promise<Batch10CrudRecord> {
    const url = `${BATCH10_ENDPOINTS[feature]}/${encodeURIComponent(input.id)}`;
    const expectedVersion = input.expectedVersion ?? options?.expectedVersion;
    const bodyPayload = buildAlcalenDomainUpdatePayload(feature, input, expectedVersion);
    const response = await this.fetchImpl(url, {
      method: "PATCH",
      headers: buildBatch10Headers(this.auth, options?.idempotencyKey),
      credentials: "same-origin",
      body: JSON.stringify(bodyPayload),
    });
    const payload = await readJsonSafe(response);
    if (!response.ok) {
      throw new AlcalenBatch10CrudError(mapBatch10HttpError(response.status, extractErrorMessage(payload)));
    }
    return parseSinglePayload(payload, input, input.id);
  }

  async remove(feature: Batch10FeatureKey, id: string, options?: Batch10RequestOptions): Promise<void> {
    const baseUrl = `${BATCH10_ENDPOINTS[feature]}/${encodeURIComponent(id)}`;
    const url =
      typeof options?.expectedVersion === "number"
        ? `${baseUrl}?expectedVersion=${encodeURIComponent(String(options.expectedVersion))}`
        : baseUrl;
    const response = await this.fetchImpl(url, {
      method: "DELETE",
      headers: buildBatch10Headers(this.auth, options?.idempotencyKey),
      credentials: "same-origin",
    });
    if (!response.ok) {
      const payload = await readJsonSafe(response);
      throw new AlcalenBatch10CrudError(mapBatch10HttpError(response.status, extractErrorMessage(payload)));
    }
  }
}

function createBatch10CrudClient(
  auth: Batch10AuthConfig,
  fetchImpl?: typeof fetch
): AlcalenBatch10CrudClient {
  return new AlcalenBatch10CrudClient(auth, fetchImpl);
}

export {
  AlcalenBatch10CrudClient,
  AlcalenBatch10CrudError,
  BATCH10_ENDPOINTS,
  INITIAL_BATCH10_CRUD_STATE,
  buildBatch10Headers,
  createBatch10CrudClient,
  mapBatch10HttpError,
  reduceBatch10CrudState,
};
export type {
  Batch10AuthConfig,
  Batch10AuthMode,
  Batch10CreateInput,
  Batch10CrudAction,
  Batch10CrudErrorDetail,
  Batch10CrudListResult,
  Batch10CrudRecord,
  Batch10CrudState,
  Batch10FeatureKey,
  Batch10RequestOptions,
  Batch10UpdateInput,
};
