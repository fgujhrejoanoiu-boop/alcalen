import {
  buildAlcalenDomainCreatePayload,
  buildAlcalenDomainUpdatePayload,
  decodeAlcalenPrismaPayloadJson,
} from "./alcalen-ui-domain-adapter";

const BATCH11_ENDPOINTS = {
  f51: "/api/v2/alcalen/email-edge-negotiator",
  f52: "/api/v2/alcalen/attribution-utm-capture",
  f53: "/api/v2/alcalen/dynamic-calendar-overlay",
  f54: "/api/v2/alcalen/smart-waitlist-backfill",
  f55: "/api/v2/alcalen/hipaa-zero-pii-masking",
} as const;

type Batch11FeatureKey = keyof typeof BATCH11_ENDPOINTS;
type Batch11AuthMode = "session" | "bearer" | "apiKey";

interface Batch11AuthConfig {
  mode: Batch11AuthMode;
  credential?: string;
}

interface Batch11CrudRecord {
  id: string;
  name: string;
  status: string;
  version: number;
  config: Record<string, unknown>;
  createdAt?: string;
  updatedAt?: string;
}

interface Batch11CrudErrorDetail {
  status: number;
  code: string;
  message: string;
  retryable: boolean;
}

class AlcalenBatch11CrudError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryable: boolean;

  constructor(detail: Batch11CrudErrorDetail) {
    super(detail.message);
    this.name = "AlcalenBatch11CrudError";
    this.status = detail.status;
    this.code = detail.code;
    this.retryable = detail.retryable;
  }
}

interface Batch11CrudState {
  items: Batch11CrudRecord[];
  loading: boolean;
  mutating: boolean;
  degradedActive: boolean;
  degradedMessage: string;
  errorMessage: string | null;
  retryLabel: string;
}

interface Batch11CreateInput {
  name: string;
  status: string;
  config: Record<string, unknown>;
}

interface Batch11UpdateInput {
  id: string;
  name: string;
  status: string;
  config: Record<string, unknown>;
  expectedVersion?: number;
}

interface Batch11RequestOptions {
  idempotencyKey?: string;
  expectedVersion?: number;
}

interface Batch11CrudListResult {
  items: Batch11CrudRecord[];
  degradedActive: boolean;
  degradedMessage: string;
}

type Batch11CrudAction =
  | { type: "LOAD_START" }
  | { type: "LOAD_SUCCESS"; items: Batch11CrudRecord[]; degradedActive?: boolean; degradedMessage?: string }
  | { type: "LOAD_ERROR"; message: string; retryLabel?: string }
  | { type: "MUTATE_START" }
  | { type: "MUTATE_UPSERT_SUCCESS"; record: Batch11CrudRecord }
  | { type: "MUTATE_DELETE_SUCCESS"; id: string }
  | { type: "MUTATE_ERROR"; message: string; retryLabel?: string }
  | { type: "CLEAR_ERROR" };

const INITIAL_BATCH11_CRUD_STATE: Batch11CrudState = {
  items: [],
  loading: false,
  mutating: false,
  degradedActive: false,
  degradedMessage: "",
  errorMessage: null,
  retryLabel: "Retry",
};

function upsertBatch11Record(items: Batch11CrudRecord[], record: Batch11CrudRecord): Batch11CrudRecord[] {
  const index = items.findIndex((item) => item.id === record.id);
  if (index === -1) {
    return [record, ...items];
  }
  return items.map((item, idx) => (idx === index ? record : item));
}

function reduceBatch11CrudState(state: Batch11CrudState, action: Batch11CrudAction): Batch11CrudState {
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
        items: upsertBatch11Record(state.items, action.record),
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

function mapBatch11HttpError(status: number, serverMessage?: string): Batch11CrudErrorDetail {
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

function buildBatch11Headers(auth: Batch11AuthConfig, idempotencyKey?: string): Record<string, string> {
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
    if (credential.toLowerCase().startsWith("bearer ")) {
      headers.Authorization = credential;
    } else {
      headers.Authorization = `Bearer ${credential}`;
    }
  } else if (auth.mode === "apiKey" && credential.length > 0) {
    headers["X-Api-Key"] = credential;
  }
  return headers;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeBatch11Record(raw: unknown): Batch11CrudRecord | null {
  if (!isObjectRecord(raw)) {
    return null;
  }
  let id = "";
  if (typeof raw.id === "string") {
    id = raw.id;
  } else if (raw.id !== undefined && raw.id !== null) {
    id = String(raw.id);
  }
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

function parseListPayload(payload: unknown): Batch11CrudListResult {
  if (Array.isArray(payload)) {
    const items = payload
      .map(normalizeBatch11Record)
      .filter((item): item is Batch11CrudRecord => item !== null);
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
    .map(normalizeBatch11Record)
    .filter((item): item is Batch11CrudRecord => item !== null);
  const degradedActive = Boolean(payload.degraded);
  const degradedMessage = typeof payload.degradedMessage === "string" ? payload.degradedMessage : "";
  return { items, degradedActive, degradedMessage };
}

function parseSinglePayload(
  payload: unknown,
  fallback: Batch11CreateInput,
  fallbackId?: string
): Batch11CrudRecord {
  let candidate: unknown = payload;
  if (isObjectRecord(payload)) {
    if (payload.data !== undefined) {
      candidate = payload.data;
    } else if (payload.item !== undefined) {
      candidate = payload.item;
    }
  }
  const normalized = normalizeBatch11Record(candidate);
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

class AlcalenBatch11CrudClient {
  private readonly auth: Batch11AuthConfig;
  private readonly fetchImpl: typeof fetch;

  constructor(auth: Batch11AuthConfig, fetchImpl: typeof fetch = globalThis.fetch) {
    this.auth = auth;
    this.fetchImpl = fetchImpl;
  }

  async list(feature: Batch11FeatureKey): Promise<Batch11CrudListResult> {
    const response = await this.fetchImpl(BATCH11_ENDPOINTS[feature], {
      method: "GET",
      headers: buildBatch11Headers(this.auth),
      credentials: "same-origin",
    });
    const payload = await readJsonSafe(response);
    if (!response.ok) {
      throw new AlcalenBatch11CrudError(mapBatch11HttpError(response.status, extractErrorMessage(payload)));
    }
    return parseListPayload(payload);
  }

  async create(
    feature: Batch11FeatureKey,
    input: Batch11CreateInput,
    options?: Batch11RequestOptions
  ): Promise<Batch11CrudRecord> {
    const response = await this.fetchImpl(BATCH11_ENDPOINTS[feature], {
      method: "POST",
      headers: buildBatch11Headers(this.auth, options?.idempotencyKey),
      credentials: "same-origin",
      body: JSON.stringify(buildAlcalenDomainCreatePayload(feature, input)),
    });
    const payload = await readJsonSafe(response);
    if (!response.ok) {
      throw new AlcalenBatch11CrudError(mapBatch11HttpError(response.status, extractErrorMessage(payload)));
    }
    return parseSinglePayload(payload, input);
  }

  async update(
    feature: Batch11FeatureKey,
    input: Batch11UpdateInput,
    options?: Batch11RequestOptions
  ): Promise<Batch11CrudRecord> {
    const url = `${BATCH11_ENDPOINTS[feature]}/${encodeURIComponent(input.id)}`;
    const expectedVersion = input.expectedVersion ?? options?.expectedVersion;
    const bodyPayload = buildAlcalenDomainUpdatePayload(feature, input, expectedVersion);
    const response = await this.fetchImpl(url, {
      method: "PATCH",
      headers: buildBatch11Headers(this.auth, options?.idempotencyKey),
      credentials: "same-origin",
      body: JSON.stringify(bodyPayload),
    });
    const payload = await readJsonSafe(response);
    if (!response.ok) {
      throw new AlcalenBatch11CrudError(mapBatch11HttpError(response.status, extractErrorMessage(payload)));
    }
    return parseSinglePayload(payload, input, input.id);
  }

  async remove(feature: Batch11FeatureKey, id: string, options?: Batch11RequestOptions): Promise<void> {
    const baseUrl = `${BATCH11_ENDPOINTS[feature]}/${encodeURIComponent(id)}`;
    let url = baseUrl;
    if (typeof options?.expectedVersion === "number") {
      url = `${baseUrl}?expectedVersion=${encodeURIComponent(String(options.expectedVersion))}`;
    }
    const response = await this.fetchImpl(url, {
      method: "DELETE",
      headers: buildBatch11Headers(this.auth, options?.idempotencyKey),
      credentials: "same-origin",
    });
    if (!response.ok) {
      const payload = await readJsonSafe(response);
      throw new AlcalenBatch11CrudError(mapBatch11HttpError(response.status, extractErrorMessage(payload)));
    }
  }
}

function createBatch11CrudClient(
  auth: Batch11AuthConfig,
  fetchImpl?: typeof fetch
): AlcalenBatch11CrudClient {
  return new AlcalenBatch11CrudClient(auth, fetchImpl);
}

export {
  AlcalenBatch11CrudClient,
  AlcalenBatch11CrudError,
  BATCH11_ENDPOINTS,
  INITIAL_BATCH11_CRUD_STATE,
  buildBatch11Headers,
  createBatch11CrudClient,
  mapBatch11HttpError,
  reduceBatch11CrudState,
};
export type {
  Batch11AuthConfig,
  Batch11AuthMode,
  Batch11CreateInput,
  Batch11CrudAction,
  Batch11CrudErrorDetail,
  Batch11CrudListResult,
  Batch11CrudRecord,
  Batch11CrudState,
  Batch11FeatureKey,
  Batch11RequestOptions,
  Batch11UpdateInput,
};
