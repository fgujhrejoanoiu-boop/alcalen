import {
  buildAlcalenDomainCreatePayload,
  buildAlcalenDomainUpdatePayload,
} from "./alcalen-ui-domain-adapter";

const BATCH2_ENDPOINT_TO_KEY: Record<string, string> = {
  "/api/v2/alcalen/ai-rescheduler": "f06",
  "/api/v2/alcalen/ai-natural-language-rescheduler": "f06",
  "/api/v2/alcalen/embeddable-sdk": "f07",
  "/api/v2/alcalen/embeddable-white-label-booking-sdk": "f07",
  "/api/v2/alcalen/two-way-mesh": "f08",
  "/api/v2/alcalen/two-way-google-outlook-caldav-mesh": "f08",
  "/api/v2/alcalen/rebac": "f09",
  "/api/v2/alcalen/r22-authzed-rebac-tenant-isolation": "f09",
  "/api/v2/alcalen/ai-router": "f10",
  "/api/v2/alcalen/r38-unified-ai-router-dlp-guardrails": "f10",
};

interface AlcalenCrudRecord {
  id: string;
  name: string;
  status: string;
  config: Record<string, unknown>;
  version?: number;
  createdAt?: string;
  updatedAt?: string;
}

interface AlcalenCrudError {
  status: number;
  code: string;
  message: string;
  retryable: boolean;
}

interface AlcalenCrudState {
  items: AlcalenCrudRecord[];
  loading: boolean;
  mutating: boolean;
  degradedActive: boolean;
  degradedMessage: string;
  errorMessage: string | null;
  retryLabel: string;
}

interface AlcalenCrudMutationInput {
  id?: string;
  name: string;
  status: string;
  config: Record<string, unknown>;
  expectedVersion?: number;
}

interface AlcalenCrudListResult {
  items: AlcalenCrudRecord[];
  degradedActive: boolean;
  degradedMessage: string;
}

type AlcalenCrudAction =
  | { type: "LOAD_START" }
  | { type: "LOAD_SUCCESS"; items: AlcalenCrudRecord[]; degradedActive?: boolean; degradedMessage?: string }
  | { type: "LOAD_ERROR"; message: string; retryLabel?: string }
  | { type: "MUTATE_START" }
  | { type: "MUTATE_UPSERT_SUCCESS"; record: AlcalenCrudRecord }
  | { type: "MUTATE_DELETE_SUCCESS"; id: string }
  | { type: "MUTATE_ERROR"; message: string; retryLabel?: string }
  | { type: "CLEAR_ERROR" };

const INITIAL_CRUD_STATE: AlcalenCrudState = {
  items: [],
  loading: false,
  mutating: false,
  degradedActive: false,
  degradedMessage: "",
  errorMessage: null,
  retryLabel: "Retry",
};

function upsertRecord(items: AlcalenCrudRecord[], record: AlcalenCrudRecord): AlcalenCrudRecord[] {
  const index = items.findIndex((item) => item.id === record.id);
  if (index === -1) {
    return [record, ...items];
  }
  return items.map((item, idx) => (idx === index ? record : item));
}

function reduceCrudState(state: AlcalenCrudState, action: AlcalenCrudAction): AlcalenCrudState {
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

function mapCrudHttpError(status: number, serverMessage?: string): AlcalenCrudError {
  const detail = serverMessage?.trim();
  if (status === 401) {
    return {
      status,
      code: "UNAUTHORIZED",
      message: detail || "Authentication required. Provide a valid Bearer token or API key.",
      retryable: false,
    };
  }
  if (status === 403) {
    return {
      status,
      code: "FORBIDDEN",
      message: detail || "Access denied. Check your tenant permissions or ReBAC policy.",
      retryable: false,
    };
  }
  if (status === 409) {
    return {
      status,
      code: "CONFLICT",
      message: detail || "Conflict detected. Refresh the panel and retry your change.",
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

function createCrudClientError(mapped: AlcalenCrudError): Error & AlcalenCrudError {
  const error = new Error(mapped.message) as Error & AlcalenCrudError;
  error.name = "AlcalenCrudClientError";
  error.status = mapped.status;
  error.code = mapped.code;
  error.retryable = mapped.retryable;
  return error;
}

function generateIdempotencyKey(featureKey: string): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return `ui-${featureKey}-${globalThis.crypto.randomUUID()}`;
  }
  return `ui-${featureKey}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function buildAuthHeaders(authToken?: string): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    "Content-Type": "application/json",
  };
  const trimmed = authToken?.trim() ?? "";
  if (trimmed.length === 0) {
    return headers;
  }
  if (trimmed.toLowerCase().startsWith("bearer ")) {
    headers.Authorization = trimmed;
    return headers;
  }
  if (trimmed.startsWith("cal_") || trimmed.startsWith("alc_")) {
    headers["x-api-key"] = trimmed;
    headers.Authorization = `Bearer ${trimmed}`;
    return headers;
  }
  headers.Authorization = `Bearer ${trimmed}`;
  return headers;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeRecord(raw: unknown): AlcalenCrudRecord | null {
  if (!isObjectRecord(raw)) {
    return null;
  }
  const id = typeof raw.id === "string" ? raw.id : String(raw.id ?? "");
  if (id.length === 0) {
    return null;
  }
  const name = typeof raw.name === "string" ? raw.name : id;
  const status = typeof raw.status === "string" ? raw.status : "active";
  const config = isObjectRecord(raw.config) ? raw.config : {};
  const version = typeof raw.version === "number" ? raw.version : undefined;
  const createdAt = typeof raw.createdAt === "string" ? raw.createdAt : undefined;
  const updatedAt = typeof raw.updatedAt === "string" ? raw.updatedAt : undefined;
  return { id, name, status, config, version, createdAt, updatedAt };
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

function extractRawList(payload: Record<string, unknown>): unknown[] {
  if (Array.isArray(payload.data)) {
    return payload.data;
  }
  if (Array.isArray(payload.items)) {
    return payload.items;
  }
  return [];
}

function parseListPayload(payload: unknown): AlcalenCrudListResult {
  if (Array.isArray(payload)) {
    const items = payload.map(normalizeRecord).filter((item): item is AlcalenCrudRecord => item !== null);
    return { items, degradedActive: false, degradedMessage: "" };
  }
  if (!isObjectRecord(payload)) {
    return { items: [], degradedActive: false, degradedMessage: "" };
  }
  const rawList = extractRawList(payload);
  const items = rawList.map(normalizeRecord).filter((item): item is AlcalenCrudRecord => item !== null);
  const degradedActive = Boolean(payload.degraded);
  const degradedMessage = typeof payload.degradedMessage === "string" ? payload.degradedMessage : "";
  return { items, degradedActive, degradedMessage };
}

function parseSinglePayload(payload: unknown, fallback: AlcalenCrudMutationInput): AlcalenCrudRecord {
  const candidate = isObjectRecord(payload) ? (payload.data ?? payload.item ?? payload) : payload;
  const normalized = normalizeRecord(candidate);
  if (normalized) {
    return normalized;
  }
  return {
    id: fallback.id ?? "created",
    name: fallback.name,
    status: fallback.status,
    config: fallback.config,
  };
}

async function fetchCrudList(endpoint: string, authToken?: string): Promise<AlcalenCrudListResult> {
  const response = await fetch(endpoint, {
    method: "GET",
    headers: buildAuthHeaders(authToken),
    credentials: "same-origin",
  });
  const payload = await readJsonSafe(response);
  if (!response.ok) {
    const mapped = mapCrudHttpError(response.status, extractErrorMessage(payload));
    throw createCrudClientError(mapped);
  }
  return parseListPayload(payload);
}

async function mutateCrudRecord(
  endpoint: string,
  input: AlcalenCrudMutationInput,
  authToken?: string
): Promise<AlcalenCrudRecord> {
  const targetId = input.id;
  const isUpdate = typeof targetId === "string" && targetId.length > 0;
  const url = isUpdate ? `${endpoint}/${encodeURIComponent(targetId)}` : endpoint;
  const method = isUpdate ? "PATCH" : "POST";
  const featureKey = BATCH2_ENDPOINT_TO_KEY[endpoint] ?? "f06";
  const headers = buildAuthHeaders(authToken);
  if (!isUpdate) {
    headers["Idempotency-Key"] = generateIdempotencyKey(featureKey);
  }
  const bodyPayload = isUpdate
    ? buildAlcalenDomainUpdatePayload(featureKey, {
        id: targetId,
        name: input.name,
        status: input.status,
        config: input.config,
        expectedVersion: input.expectedVersion ?? 1,
      })
    : buildAlcalenDomainCreatePayload(featureKey, input);
  const response = await fetch(url, {
    method,
    headers,
    credentials: "same-origin",
    body: JSON.stringify(bodyPayload),
  });
  const payload = await readJsonSafe(response);
  if (!response.ok) {
    const mapped = mapCrudHttpError(response.status, extractErrorMessage(payload));
    throw createCrudClientError(mapped);
  }
  return parseSinglePayload(payload, input);
}

async function deleteCrudRecord(endpoint: string, id: string, authToken?: string): Promise<void> {
  const url = `${endpoint}/${encodeURIComponent(id)}`;
  const response = await fetch(url, {
    method: "DELETE",
    headers: buildAuthHeaders(authToken),
    credentials: "same-origin",
  });
  if (!response.ok) {
    const payload = await readJsonSafe(response);
    const mapped = mapCrudHttpError(response.status, extractErrorMessage(payload));
    throw createCrudClientError(mapped);
  }
}

export {
  INITIAL_CRUD_STATE,
  buildAuthHeaders,
  deleteCrudRecord,
  fetchCrudList,
  mapCrudHttpError,
  mutateCrudRecord,
  reduceCrudState,
};
export type {
  AlcalenCrudAction,
  AlcalenCrudError,
  AlcalenCrudListResult,
  AlcalenCrudMutationInput,
  AlcalenCrudRecord,
  AlcalenCrudState,
};
