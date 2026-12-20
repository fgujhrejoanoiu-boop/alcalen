import {
  buildAlcalenDomainCreatePayload,
  buildAlcalenDomainUpdatePayload,
  decodeAlcalenPrismaPayloadJson,
} from "./alcalen-ui-domain-adapter";

const BATCH15_ENDPOINTS = {
  f71: "/api/v2/alcalen/data-residency",
  f72: "/api/v2/alcalen/group-seating",
  f73: "/api/v2/alcalen/ooo-handoff",
  f74: "/api/v2/alcalen/fair-billing-meter",
  f75: "/api/v2/alcalen/air-gapped-enterprise-kit",
} as const;

type Batch15FeatureKey = keyof typeof BATCH15_ENDPOINTS;
type Batch15AuthMode = "session" | "bearer" | "apiKey";

interface Batch15AuthConfig {
  mode: Batch15AuthMode;
  credential?: string;
}

interface Batch15CrudRecord {
  id: string;
  name: string;
  status: string;
  version: number;
  config: Record<string, unknown>;
  createdAt?: string;
  updatedAt?: string;
}

interface Batch15CrudErrorDetail {
  status: number;
  code: string;
  message: string;
  retryable: boolean;
}

class AlcalenBatch15CrudError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryable: boolean;

  constructor(detail: Batch15CrudErrorDetail) {
    super(detail.message);
    this.name = "AlcalenBatch15CrudError";
    this.status = detail.status;
    this.code = detail.code;
    this.retryable = detail.retryable;
  }
}

interface Batch15CrudState {
  items: Batch15CrudRecord[];
  loading: boolean;
  mutating: boolean;
  degradedActive: boolean;
  degradedMessage: string;
  errorMessage: string | null;
  retryLabel: string;
}

interface Batch15CreateInput {
  name: string;
  status: string;
  config: Record<string, unknown>;
}

interface Batch15UpdateInput {
  id: string;
  name: string;
  status: string;
  config: Record<string, unknown>;
  expectedVersion?: number;
}

interface Batch15RequestOptions {
  idempotencyKey?: string;
  expectedVersion?: number;
}

interface Batch15CrudListResult {
  items: Batch15CrudRecord[];
  degradedActive: boolean;
  degradedMessage: string;
}

type Batch15CrudAction =
  | { type: "LOAD_START" }
  | { type: "LOAD_SUCCESS"; items: Batch15CrudRecord[]; degradedActive?: boolean; degradedMessage?: string }
  | { type: "LOAD_ERROR"; message: string; retryLabel?: string }
  | { type: "MUTATE_START" }
  | { type: "MUTATE_UPSERT_SUCCESS"; record: Batch15CrudRecord }
  | { type: "MUTATE_DELETE_SUCCESS"; id: string }
  | { type: "MUTATE_ERROR"; message: string; retryLabel?: string }
  | { type: "CLEAR_ERROR" };

const INITIAL_BATCH15_CRUD_STATE: Batch15CrudState = {
  items: [],
  loading: false,
  mutating: false,
  degradedActive: false,
  degradedMessage: "",
  errorMessage: null,
  retryLabel: "Retry",
};

function upsertBatch15Record(items: Batch15CrudRecord[], record: Batch15CrudRecord): Batch15CrudRecord[] {
  const index = items.findIndex((item) => item.id === record.id);
  if (index === -1) {
    return [record, ...items];
  }
  return items.map((item, idx) => (idx === index ? record : item));
}

function reduceBatch15CrudState(state: Batch15CrudState, action: Batch15CrudAction): Batch15CrudState {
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
        items: upsertBatch15Record(state.items, action.record),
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

function mapBatch15HttpError(status: number, serverMessage?: string): Batch15CrudErrorDetail {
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

function buildBatch15Headers(auth: Batch15AuthConfig, idempotencyKey?: string): Record<string, string> {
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

function normalizeBatch15Record(raw: unknown): Batch15CrudRecord | null {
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

function parseListPayload(payload: unknown): Batch15CrudListResult {
  if (Array.isArray(payload)) {
    const items = payload
      .map(normalizeBatch15Record)
      .filter((item): item is Batch15CrudRecord => item !== null);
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
    .map(normalizeBatch15Record)
    .filter((item): item is Batch15CrudRecord => item !== null);
  const degradedActive = Boolean(payload.degraded);
  const degradedMessage = typeof payload.degradedMessage === "string" ? payload.degradedMessage : "";
  return { items, degradedActive, degradedMessage };
}

function parseSinglePayload(
  payload: unknown,
  fallback: Batch15CreateInput,
  fallbackId?: string
): Batch15CrudRecord {
  let candidate: unknown = payload;
  if (isObjectRecord(payload)) {
    if (payload.data !== undefined) {
      candidate = payload.data;
    } else if (payload.item !== undefined) {
      candidate = payload.item;
    }
  }
  const normalized = normalizeBatch15Record(candidate);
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

class AlcalenBatch15CrudClient {
  private readonly auth: Batch15AuthConfig;
  private readonly fetchImpl: typeof fetch;

  constructor(auth: Batch15AuthConfig, fetchImpl: typeof fetch = globalThis.fetch) {
    this.auth = auth;
    this.fetchImpl = fetchImpl;
  }

  async list(feature: Batch15FeatureKey): Promise<Batch15CrudListResult> {
    const response = await this.fetchImpl(BATCH15_ENDPOINTS[feature], {
      method: "GET",
      headers: buildBatch15Headers(this.auth),
      credentials: "same-origin",
    });
    const payload = await readJsonSafe(response);
    if (!response.ok) {
      throw new AlcalenBatch15CrudError(mapBatch15HttpError(response.status, extractErrorMessage(payload)));
    }
    return parseListPayload(payload);
  }

  async create(
    feature: Batch15FeatureKey,
    input: Batch15CreateInput,
    options?: Batch15RequestOptions
  ): Promise<Batch15CrudRecord> {
    const response = await this.fetchImpl(BATCH15_ENDPOINTS[feature], {
      method: "POST",
      headers: buildBatch15Headers(this.auth, options?.idempotencyKey),
      credentials: "same-origin",
      body: JSON.stringify(buildAlcalenDomainCreatePayload(feature, input)),
    });
    const payload = await readJsonSafe(response);
    if (!response.ok) {
      throw new AlcalenBatch15CrudError(mapBatch15HttpError(response.status, extractErrorMessage(payload)));
    }
    return parseSinglePayload(payload, input);
  }

  async update(
    feature: Batch15FeatureKey,
    input: Batch15UpdateInput,
    options?: Batch15RequestOptions
  ): Promise<Batch15CrudRecord> {
    const url = `${BATCH15_ENDPOINTS[feature]}/${encodeURIComponent(input.id)}`;
    const expectedVersion = input.expectedVersion ?? options?.expectedVersion;
    const bodyPayload = buildAlcalenDomainUpdatePayload(feature, input, expectedVersion);
    const response = await this.fetchImpl(url, {
      method: "PATCH",
      headers: buildBatch15Headers(this.auth, options?.idempotencyKey),
      credentials: "same-origin",
      body: JSON.stringify(bodyPayload),
    });
    const payload = await readJsonSafe(response);
    if (!response.ok) {
      throw new AlcalenBatch15CrudError(mapBatch15HttpError(response.status, extractErrorMessage(payload)));
    }
    return parseSinglePayload(payload, input, input.id);
  }

  async remove(feature: Batch15FeatureKey, id: string, options?: Batch15RequestOptions): Promise<void> {
    const baseUrl = `${BATCH15_ENDPOINTS[feature]}/${encodeURIComponent(id)}`;
    let url = baseUrl;
    if (typeof options?.expectedVersion === "number") {
      url = `${baseUrl}?expectedVersion=${encodeURIComponent(String(options.expectedVersion))}`;
    }
    const response = await this.fetchImpl(url, {
      method: "DELETE",
      headers: buildBatch15Headers(this.auth, options?.idempotencyKey),
      credentials: "same-origin",
    });
    if (!response.ok) {
      const payload = await readJsonSafe(response);
      throw new AlcalenBatch15CrudError(mapBatch15HttpError(response.status, extractErrorMessage(payload)));
    }
  }
}

function createBatch15CrudClient(
  auth: Batch15AuthConfig,
  fetchImpl?: typeof fetch
): AlcalenBatch15CrudClient {
  return new AlcalenBatch15CrudClient(auth, fetchImpl);
}

export {
  AlcalenBatch15CrudClient,
  AlcalenBatch15CrudError,
  BATCH15_ENDPOINTS,
  INITIAL_BATCH15_CRUD_STATE,
  buildBatch15Headers,
  createBatch15CrudClient,
  mapBatch15HttpError,
  reduceBatch15CrudState,
};
export type {
  Batch15AuthConfig,
  Batch15AuthMode,
  Batch15CreateInput,
  Batch15CrudAction,
  Batch15CrudErrorDetail,
  Batch15CrudListResult,
  Batch15CrudRecord,
  Batch15CrudState,
  Batch15FeatureKey,
  Batch15RequestOptions,
  Batch15UpdateInput,
};
