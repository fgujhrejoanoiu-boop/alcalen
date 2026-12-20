import {
  buildAlcalenDomainCreatePayload,
  buildAlcalenDomainUpdatePayload,
  decodeAlcalenPrismaPayloadJson,
} from "./alcalen-ui-domain-adapter";

const BATCH12_ENDPOINTS = {
  f56: "/api/v2/alcalen/pre-booking-nda-gate",
  f57: "/api/v2/alcalen/recurring-package-credits",
  f58: "/api/v2/alcalen/focus-time-clustering",
  f59: "/api/v2/alcalen/live-instant-call-queue",
  f60: "/api/v2/alcalen/exec-delegate-proxy",
} as const;

type Batch12FeatureKey = keyof typeof BATCH12_ENDPOINTS;
type Batch12AuthMode = "session" | "bearer" | "apiKey";

interface Batch12AuthConfig {
  mode: Batch12AuthMode;
  credential?: string;
}

interface Batch12CrudRecord {
  id: string;
  name: string;
  status: string;
  version: number;
  config: Record<string, unknown>;
  createdAt?: string;
  updatedAt?: string;
}

interface Batch12CrudErrorDetail {
  status: number;
  code: string;
  message: string;
  retryable: boolean;
}

class AlcalenBatch12CrudError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryable: boolean;

  constructor(detail: Batch12CrudErrorDetail) {
    super(detail.message);
    this.name = "AlcalenBatch12CrudError";
    this.status = detail.status;
    this.code = detail.code;
    this.retryable = detail.retryable;
  }
}

interface Batch12CrudState {
  items: Batch12CrudRecord[];
  loading: boolean;
  mutating: boolean;
  degradedActive: boolean;
  degradedMessage: string;
  errorMessage: string | null;
  retryLabel: string;
}

interface Batch12CreateInput {
  name: string;
  status: string;
  config: Record<string, unknown>;
}

interface Batch12UpdateInput {
  id: string;
  name: string;
  status: string;
  config: Record<string, unknown>;
  expectedVersion?: number;
}

interface Batch12RequestOptions {
  idempotencyKey?: string;
  expectedVersion?: number;
}

interface Batch12CrudListResult {
  items: Batch12CrudRecord[];
  degradedActive: boolean;
  degradedMessage: string;
}

type Batch12CrudAction =
  | { type: "LOAD_START" }
  | { type: "LOAD_SUCCESS"; items: Batch12CrudRecord[]; degradedActive?: boolean; degradedMessage?: string }
  | { type: "LOAD_ERROR"; message: string; retryLabel?: string }
  | { type: "MUTATE_START" }
  | { type: "MUTATE_UPSERT_SUCCESS"; record: Batch12CrudRecord }
  | { type: "MUTATE_DELETE_SUCCESS"; id: string }
  | { type: "MUTATE_ERROR"; message: string; retryLabel?: string }
  | { type: "CLEAR_ERROR" };

const INITIAL_BATCH12_CRUD_STATE: Batch12CrudState = {
  items: [],
  loading: false,
  mutating: false,
  degradedActive: false,
  degradedMessage: "",
  errorMessage: null,
  retryLabel: "Retry",
};

function upsertBatch12Record(items: Batch12CrudRecord[], record: Batch12CrudRecord): Batch12CrudRecord[] {
  const index = items.findIndex((item) => item.id === record.id);
  if (index === -1) {
    return [record, ...items];
  }
  return items.map((item, idx) => (idx === index ? record : item));
}

function reduceBatch12CrudState(state: Batch12CrudState, action: Batch12CrudAction): Batch12CrudState {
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
        items: upsertBatch12Record(state.items, action.record),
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

function mapBatch12HttpError(status: number, serverMessage?: string): Batch12CrudErrorDetail {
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

function buildBatch12Headers(auth: Batch12AuthConfig, idempotencyKey?: string): Record<string, string> {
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

function normalizeBatch12Record(raw: unknown): Batch12CrudRecord | null {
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

function parseListPayload(payload: unknown): Batch12CrudListResult {
  if (Array.isArray(payload)) {
    const items = payload
      .map(normalizeBatch12Record)
      .filter((item): item is Batch12CrudRecord => item !== null);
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
    .map(normalizeBatch12Record)
    .filter((item): item is Batch12CrudRecord => item !== null);
  const degradedActive = Boolean(payload.degraded);
  const degradedMessage = typeof payload.degradedMessage === "string" ? payload.degradedMessage : "";
  return { items, degradedActive, degradedMessage };
}

function parseSinglePayload(
  payload: unknown,
  fallback: Batch12CreateInput,
  fallbackId?: string
): Batch12CrudRecord {
  let candidate: unknown = payload;
  if (isObjectRecord(payload)) {
    if (payload.data !== undefined) {
      candidate = payload.data;
    } else if (payload.item !== undefined) {
      candidate = payload.item;
    }
  }
  const normalized = normalizeBatch12Record(candidate);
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

class AlcalenBatch12CrudClient {
  private readonly auth: Batch12AuthConfig;
  private readonly fetchImpl: typeof fetch;

  constructor(auth: Batch12AuthConfig, fetchImpl: typeof fetch = globalThis.fetch) {
    this.auth = auth;
    this.fetchImpl = fetchImpl;
  }

  async list(feature: Batch12FeatureKey): Promise<Batch12CrudListResult> {
    const response = await this.fetchImpl(BATCH12_ENDPOINTS[feature], {
      method: "GET",
      headers: buildBatch12Headers(this.auth),
      credentials: "same-origin",
    });
    const payload = await readJsonSafe(response);
    if (!response.ok) {
      throw new AlcalenBatch12CrudError(mapBatch12HttpError(response.status, extractErrorMessage(payload)));
    }
    return parseListPayload(payload);
  }

  async create(
    feature: Batch12FeatureKey,
    input: Batch12CreateInput,
    options?: Batch12RequestOptions
  ): Promise<Batch12CrudRecord> {
    const response = await this.fetchImpl(BATCH12_ENDPOINTS[feature], {
      method: "POST",
      headers: buildBatch12Headers(this.auth, options?.idempotencyKey),
      credentials: "same-origin",
      body: JSON.stringify(buildAlcalenDomainCreatePayload(feature, input)),
    });
    const payload = await readJsonSafe(response);
    if (!response.ok) {
      throw new AlcalenBatch12CrudError(mapBatch12HttpError(response.status, extractErrorMessage(payload)));
    }
    return parseSinglePayload(payload, input);
  }

  async update(
    feature: Batch12FeatureKey,
    input: Batch12UpdateInput,
    options?: Batch12RequestOptions
  ): Promise<Batch12CrudRecord> {
    const url = `${BATCH12_ENDPOINTS[feature]}/${encodeURIComponent(input.id)}`;
    const expectedVersion = input.expectedVersion ?? options?.expectedVersion;
    const bodyPayload = buildAlcalenDomainUpdatePayload(feature, input, expectedVersion);
    const response = await this.fetchImpl(url, {
      method: "PATCH",
      headers: buildBatch12Headers(this.auth, options?.idempotencyKey),
      credentials: "same-origin",
      body: JSON.stringify(bodyPayload),
    });
    const payload = await readJsonSafe(response);
    if (!response.ok) {
      throw new AlcalenBatch12CrudError(mapBatch12HttpError(response.status, extractErrorMessage(payload)));
    }
    return parseSinglePayload(payload, input, input.id);
  }

  async remove(feature: Batch12FeatureKey, id: string, options?: Batch12RequestOptions): Promise<void> {
    const baseUrl = `${BATCH12_ENDPOINTS[feature]}/${encodeURIComponent(id)}`;
    let url = baseUrl;
    if (typeof options?.expectedVersion === "number") {
      url = `${baseUrl}?expectedVersion=${encodeURIComponent(String(options.expectedVersion))}`;
    }
    const response = await this.fetchImpl(url, {
      method: "DELETE",
      headers: buildBatch12Headers(this.auth, options?.idempotencyKey),
      credentials: "same-origin",
    });
    if (!response.ok) {
      const payload = await readJsonSafe(response);
      throw new AlcalenBatch12CrudError(mapBatch12HttpError(response.status, extractErrorMessage(payload)));
    }
  }
}

function createBatch12CrudClient(
  auth: Batch12AuthConfig,
  fetchImpl?: typeof fetch
): AlcalenBatch12CrudClient {
  return new AlcalenBatch12CrudClient(auth, fetchImpl);
}

export {
  AlcalenBatch12CrudClient,
  AlcalenBatch12CrudError,
  BATCH12_ENDPOINTS,
  INITIAL_BATCH12_CRUD_STATE,
  buildBatch12Headers,
  createBatch12CrudClient,
  mapBatch12HttpError,
  reduceBatch12CrudState,
};
export type {
  Batch12AuthConfig,
  Batch12AuthMode,
  Batch12CreateInput,
  Batch12CrudAction,
  Batch12CrudErrorDetail,
  Batch12CrudListResult,
  Batch12CrudRecord,
  Batch12CrudState,
  Batch12FeatureKey,
  Batch12RequestOptions,
  Batch12UpdateInput,
};
