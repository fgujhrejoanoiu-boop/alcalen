import {
  buildAlcalenDomainCreatePayload,
  buildAlcalenDomainUpdatePayload,
  decodeAlcalenPrismaPayloadJson,
} from "./alcalen-ui-domain-adapter";

const BATCH14_ENDPOINTS = {
  f66: "/api/v2/alcalen/collective-poll",
  f67: "/api/v2/alcalen/workflow-triggers",
  f68: "/api/v2/alcalen/conversion-noshow-bi",
  f69: "/api/v2/alcalen/agentic-scheduling-mcp",
  f70: "/api/v2/alcalen/custom-domain-mailer",
} as const;

type Batch14FeatureKey = keyof typeof BATCH14_ENDPOINTS;
type Batch14AuthMode = "session" | "bearer" | "apiKey";

interface Batch14AuthConfig {
  mode: Batch14AuthMode;
  credential?: string;
}

interface Batch14CrudRecord {
  id: string;
  name: string;
  status: string;
  version: number;
  config: Record<string, unknown>;
  createdAt?: string;
  updatedAt?: string;
}

interface Batch14CrudErrorDetail {
  status: number;
  code: string;
  message: string;
  retryable: boolean;
}

class AlcalenBatch14CrudError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryable: boolean;

  constructor(detail: Batch14CrudErrorDetail) {
    super(detail.message);
    this.name = "AlcalenBatch14CrudError";
    this.status = detail.status;
    this.code = detail.code;
    this.retryable = detail.retryable;
  }
}

interface Batch14CrudState {
  items: Batch14CrudRecord[];
  loading: boolean;
  mutating: boolean;
  degradedActive: boolean;
  degradedMessage: string;
  errorMessage: string | null;
  retryLabel: string;
}

interface Batch14CreateInput {
  name: string;
  status: string;
  config: Record<string, unknown>;
}

interface Batch14UpdateInput {
  id: string;
  name: string;
  status: string;
  config: Record<string, unknown>;
  expectedVersion?: number;
}

interface Batch14RequestOptions {
  idempotencyKey?: string;
  expectedVersion?: number;
}

interface Batch14CrudListResult {
  items: Batch14CrudRecord[];
  degradedActive: boolean;
  degradedMessage: string;
}

type Batch14CrudAction =
  | { type: "LOAD_START" }
  | { type: "LOAD_SUCCESS"; items: Batch14CrudRecord[]; degradedActive?: boolean; degradedMessage?: string }
  | { type: "LOAD_ERROR"; message: string; retryLabel?: string }
  | { type: "MUTATE_START" }
  | { type: "MUTATE_UPSERT_SUCCESS"; record: Batch14CrudRecord }
  | { type: "MUTATE_DELETE_SUCCESS"; id: string }
  | { type: "MUTATE_ERROR"; message: string; retryLabel?: string }
  | { type: "CLEAR_ERROR" };

const INITIAL_BATCH14_CRUD_STATE: Batch14CrudState = {
  items: [],
  loading: false,
  mutating: false,
  degradedActive: false,
  degradedMessage: "",
  errorMessage: null,
  retryLabel: "Retry",
};

function upsertBatch14Record(items: Batch14CrudRecord[], record: Batch14CrudRecord): Batch14CrudRecord[] {
  const index = items.findIndex((item) => item.id === record.id);
  if (index === -1) {
    return [record, ...items];
  }
  return items.map((item, idx) => (idx === index ? record : item));
}

function reduceBatch14CrudState(state: Batch14CrudState, action: Batch14CrudAction): Batch14CrudState {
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
        items: upsertBatch14Record(state.items, action.record),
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

function mapBatch14HttpError(status: number, serverMessage?: string): Batch14CrudErrorDetail {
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

function buildBatch14Headers(auth: Batch14AuthConfig, idempotencyKey?: string): Record<string, string> {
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

function normalizeBatch14Record(raw: unknown): Batch14CrudRecord | null {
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

function parseListPayload(payload: unknown): Batch14CrudListResult {
  if (Array.isArray(payload)) {
    const items = payload
      .map(normalizeBatch14Record)
      .filter((item): item is Batch14CrudRecord => item !== null);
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
    .map(normalizeBatch14Record)
    .filter((item): item is Batch14CrudRecord => item !== null);
  const degradedActive = Boolean(payload.degraded);
  const degradedMessage = typeof payload.degradedMessage === "string" ? payload.degradedMessage : "";
  return { items, degradedActive, degradedMessage };
}

function parseSinglePayload(
  payload: unknown,
  fallback: Batch14CreateInput,
  fallbackId?: string
): Batch14CrudRecord {
  let candidate: unknown = payload;
  if (isObjectRecord(payload)) {
    if (payload.data !== undefined) {
      candidate = payload.data;
    } else if (payload.item !== undefined) {
      candidate = payload.item;
    }
  }
  const normalized = normalizeBatch14Record(candidate);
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

class AlcalenBatch14CrudClient {
  private readonly auth: Batch14AuthConfig;
  private readonly fetchImpl: typeof fetch;

  constructor(auth: Batch14AuthConfig, fetchImpl: typeof fetch = globalThis.fetch) {
    this.auth = auth;
    this.fetchImpl = fetchImpl;
  }

  async list(feature: Batch14FeatureKey): Promise<Batch14CrudListResult> {
    const response = await this.fetchImpl(BATCH14_ENDPOINTS[feature], {
      method: "GET",
      headers: buildBatch14Headers(this.auth),
      credentials: "same-origin",
    });
    const payload = await readJsonSafe(response);
    if (!response.ok) {
      throw new AlcalenBatch14CrudError(mapBatch14HttpError(response.status, extractErrorMessage(payload)));
    }
    return parseListPayload(payload);
  }

  async create(
    feature: Batch14FeatureKey,
    input: Batch14CreateInput,
    options?: Batch14RequestOptions
  ): Promise<Batch14CrudRecord> {
    const response = await this.fetchImpl(BATCH14_ENDPOINTS[feature], {
      method: "POST",
      headers: buildBatch14Headers(this.auth, options?.idempotencyKey),
      credentials: "same-origin",
      body: JSON.stringify(buildAlcalenDomainCreatePayload(feature, input)),
    });
    const payload = await readJsonSafe(response);
    if (!response.ok) {
      throw new AlcalenBatch14CrudError(mapBatch14HttpError(response.status, extractErrorMessage(payload)));
    }
    return parseSinglePayload(payload, input);
  }

  async update(
    feature: Batch14FeatureKey,
    input: Batch14UpdateInput,
    options?: Batch14RequestOptions
  ): Promise<Batch14CrudRecord> {
    const url = `${BATCH14_ENDPOINTS[feature]}/${encodeURIComponent(input.id)}`;
    const expectedVersion = input.expectedVersion ?? options?.expectedVersion;
    const bodyPayload = buildAlcalenDomainUpdatePayload(feature, input, expectedVersion);
    const response = await this.fetchImpl(url, {
      method: "PATCH",
      headers: buildBatch14Headers(this.auth, options?.idempotencyKey),
      credentials: "same-origin",
      body: JSON.stringify(bodyPayload),
    });
    const payload = await readJsonSafe(response);
    if (!response.ok) {
      throw new AlcalenBatch14CrudError(mapBatch14HttpError(response.status, extractErrorMessage(payload)));
    }
    return parseSinglePayload(payload, input, input.id);
  }

  async remove(feature: Batch14FeatureKey, id: string, options?: Batch14RequestOptions): Promise<void> {
    const baseUrl = `${BATCH14_ENDPOINTS[feature]}/${encodeURIComponent(id)}`;
    let url = baseUrl;
    if (typeof options?.expectedVersion === "number") {
      url = `${baseUrl}?expectedVersion=${encodeURIComponent(String(options.expectedVersion))}`;
    }
    const response = await this.fetchImpl(url, {
      method: "DELETE",
      headers: buildBatch14Headers(this.auth, options?.idempotencyKey),
      credentials: "same-origin",
    });
    if (!response.ok) {
      const payload = await readJsonSafe(response);
      throw new AlcalenBatch14CrudError(mapBatch14HttpError(response.status, extractErrorMessage(payload)));
    }
  }
}

function createBatch14CrudClient(
  auth: Batch14AuthConfig,
  fetchImpl?: typeof fetch
): AlcalenBatch14CrudClient {
  return new AlcalenBatch14CrudClient(auth, fetchImpl);
}

export {
  AlcalenBatch14CrudClient,
  AlcalenBatch14CrudError,
  BATCH14_ENDPOINTS,
  INITIAL_BATCH14_CRUD_STATE,
  buildBatch14Headers,
  createBatch14CrudClient,
  mapBatch14HttpError,
  reduceBatch14CrudState,
};
export type {
  Batch14AuthConfig,
  Batch14AuthMode,
  Batch14CreateInput,
  Batch14CrudAction,
  Batch14CrudErrorDetail,
  Batch14CrudListResult,
  Batch14CrudRecord,
  Batch14CrudState,
  Batch14FeatureKey,
  Batch14RequestOptions,
  Batch14UpdateInput,
};
