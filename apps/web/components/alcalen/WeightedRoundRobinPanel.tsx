"use client";
import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useState } from "react";
import type {
  WeightedRoutingRequest,
  WeightedRoutingState,
  WeightedRoutingStatus,
} from "../../../../core/weighted/weighted_round_robin_sla_routing_schema";
import { AlcalenPanelChrome } from "./AlcalenPanelChrome";
import {
  BookingWorkspace,
  field,
  hostIds,
  InputField,
  optionalBooking,
  type TeamScope,
} from "./BookingWorkspace";

const WEIGHTED_ROUTING_ENDPOINT = "/api/v2/alcalen/weighted-round-robin-sla-routing";

interface WeightedRoundRobinPanelProps {
  authToken?: string;
  apiBaseUrl?: string;
  initialStates?: readonly WeightedRoutingState[];
  autoFetch?: boolean;
}

interface WeightedPanelUiState {
  loading: boolean;
  mutating: boolean;
  errorMessage: string | null;
  degradedActive: boolean;
  items: WeightedRoutingState[];
}

type WeightedPanelAction =
  | { type: "FETCH_START" }
  | { type: "FETCH_SUCCESS"; items: WeightedRoutingState[] }
  | { type: "FETCH_ERROR"; message: string }
  | { type: "MUTATION_START" }
  | { type: "UPSERT_ITEM"; item: WeightedRoutingState }
  | { type: "REMOVE_ITEM"; id: string }
  | { type: "MUTATION_ERROR"; message: string };

function hasDegradedWeightedState(items: readonly WeightedRoutingState[]): boolean {
  for (const item of items) {
    if (item.fallbackUsed || item.status === "DEGRADED_FALLBACK") {
      return true;
    }
  }
  return false;
}

function mapWeightedRoutingHttpError(status: number, serverMessage?: string): string {
  if (status === 401) {
    return "401 Unauthorized: Provide a valid Bearer token or API key to access weighted routing.";
  }
  if (status === 403) {
    return "403 Forbidden: Your tenant role lacks permission for weighted round-robin routing.";
  }
  if (status === 409) {
    return "409 Conflict: Record version changed concurrently. Refresh and retry your update.";
  }
  if (status === 429) {
    return "429 Rate Limited: Too many routing requests. Wait briefly before retrying.";
  }
  if (serverMessage && serverMessage.trim().length > 0) {
    return `HTTP ${status}: ${serverMessage.trim()}`;
  }
  return `HTTP ${status}: Weighted round-robin routing request failed.`;
}

function buildWeightedRoutingHeaders(authToken?: string, idempotencyKey?: string): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    "Content-Type": "application/json",
  };
  if (authToken && authToken.trim().length > 0) {
    const trimmed = authToken.trim();
    if (trimmed.toLowerCase().startsWith("bearer ")) {
      headers.Authorization = trimmed;
    } else {
      headers.Authorization = `Bearer ${trimmed}`;
    }
  }
  if (idempotencyKey && idempotencyKey.trim().length > 0) {
    headers["Idempotency-Key"] = idempotencyKey.trim();
  }
  return headers;
}

function createWeightedRoutingPayload(
  queueName: string,
  hostId: string,
  slaDeadlineMs: number,
  idempotencyKey: string
): WeightedRoutingRequest {
  return {
    schemaVersion: "internal.core.v1",
    idempotencyKey,
    queueName: queueName.trim(),
    slaDeadlineMs,
    candidates: [
      {
        hostId: hostId.trim(),
        weight: 100,
        activeLoad: 1,
        maxCapacity: 25,
        avgResponseMs: 42,
        healthy: true,
      },
    ],
    stages: [
      {
        stageId: "intake",
        dependsOn: [],
        priority: 10,
      },
    ],
  };
}

function reduceWeightedRoutingState(
  state: WeightedPanelUiState,
  action: WeightedPanelAction
): WeightedPanelUiState {
  if (action.type === "FETCH_START") {
    return { ...state, loading: true, errorMessage: null };
  }
  if (action.type === "FETCH_SUCCESS") {
    return {
      loading: false,
      mutating: false,
      errorMessage: null,
      degradedActive: hasDegradedWeightedState(action.items),
      items: action.items,
    };
  }
  if (action.type === "FETCH_ERROR") {
    return { ...state, loading: false, mutating: false, errorMessage: action.message };
  }
  if (action.type === "MUTATION_START") {
    return { ...state, mutating: true, errorMessage: null };
  }
  if (action.type === "UPSERT_ITEM") {
    const nextItems: WeightedRoutingState[] = [];
    let replaced = false;
    for (const existing of state.items) {
      if (existing.id === action.item.id) {
        nextItems.push(action.item);
        replaced = true;
      } else {
        nextItems.push(existing);
      }
    }
    if (!replaced) {
      nextItems.unshift(action.item);
    }
    return {
      loading: false,
      mutating: false,
      errorMessage: null,
      degradedActive: hasDegradedWeightedState(nextItems),
      items: nextItems,
    };
  }
  if (action.type === "REMOVE_ITEM") {
    const remaining = state.items.filter((item) => item.id !== action.id);
    return {
      loading: false,
      mutating: false,
      errorMessage: null,
      degradedActive: hasDegradedWeightedState(remaining),
      items: remaining,
    };
  }
  return { ...state, mutating: false, errorMessage: action.message };
}

function extractWeightedList(body: unknown): WeightedRoutingState[] {
  if (Array.isArray(body)) {
    return body as WeightedRoutingState[];
  }
  if (typeof body === "object" && body !== null) {
    const record = body as Record<string, unknown>;
    if (Array.isArray(record.data)) {
      return record.data as WeightedRoutingState[];
    }
    if (Array.isArray(record.items)) {
      return record.items as WeightedRoutingState[];
    }
    if (Array.isArray(record.states)) {
      return record.states as WeightedRoutingState[];
    }
  }
  return [];
}

function extractWeightedItem(body: unknown): WeightedRoutingState | null {
  if (typeof body !== "object" || body === null) {
    return null;
  }
  const record = body as Record<string, unknown>;
  if (typeof record.id === "string") {
    return body as WeightedRoutingState;
  }
  if (typeof record.data === "object" && record.data !== null) {
    return record.data as WeightedRoutingState;
  }
  if (typeof record.state === "object" && record.state !== null) {
    return record.state as WeightedRoutingState;
  }
  return null;
}

function extractErrorMessage(body: unknown): string | undefined {
  if (typeof body !== "object" || body === null) {
    return undefined;
  }
  const record = body as Record<string, unknown>;
  if (typeof record.error === "string") {
    return record.error;
  }
  if (typeof record.message === "string") {
    return record.message;
  }
  return undefined;
}

function parseSlaDeadlineMs(raw: string): number {
  const parsed = Number.parseInt(raw, 10);
  if (Number.isNaN(parsed)) {
    return 1200;
  }
  return Math.max(10, Math.min(60_000, parsed));
}

function getNextWeightedStatus(current: WeightedRoutingStatus): "ROUTED" | "CANCELLED" {
  if (current === "ROUTED") {
    return "CANCELLED";
  }
  return "ROUTED";
}

function createIdempotencyKey(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

async function requestWeightedList(
  endpointUrl: string,
  authToken: string
): Promise<{ ok: true; items: WeightedRoutingState[] } | { ok: false; message: string }> {
  try {
    const response = await fetch(endpointUrl, {
      method: "GET",
      headers: buildWeightedRoutingHeaders(authToken),
    });
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      return { ok: false, message: mapWeightedRoutingHttpError(response.status, extractErrorMessage(body)) };
    }
    return { ok: true, items: extractWeightedList(body) };
  } catch {
    return { ok: false, message: "Network error while loading weighted round-robin routing records." };
  }
}

async function requestWeightedMutation(
  url: string,
  method: "POST" | "PATCH" | "DELETE",
  headers: Record<string, string>,
  payload?: unknown
): Promise<{ ok: true; item: WeightedRoutingState | null } | { ok: false; message: string }> {
  try {
    const init: RequestInit = { method, headers };
    if (payload !== undefined) {
      init.body = JSON.stringify(payload);
    }
    const response = await fetch(url, init);
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      return { ok: false, message: mapWeightedRoutingHttpError(response.status, extractErrorMessage(body)) };
    }
    return { ok: true, item: extractWeightedItem(body) };
  } catch {
    return { ok: false, message: "Network error while mutating weighted round-robin routing record." };
  }
}

function WeightedRecordList(props: {
  items: readonly WeightedRoutingState[];
  mutating: boolean;
  onUpdate: (item: WeightedRoutingState) => void;
  onDelete: (id: string) => void;
}): ReactElement {
  const { items, mutating, onUpdate, onDelete } = props;
  return (
    <ul aria-live="polite" className="alcalen-record-list">
      {items.map((item) => (
        <li className="alcalen-record-item" key={item.id}>
          <div>
            <strong>{item.selectedHostId ?? "Unassigned"}</strong> — <span>{item.status}</span> (
            <span>v{item.version}</span>, <span>{item.measuredLatencyMs}ms</span>)
          </div>
          <div className="alcalen-record-actions">
            <button disabled={mutating} onClick={() => onUpdate(item)} type="button">
              Update Status
            </button>
            <button disabled={mutating} onClick={() => onDelete(item.id)} type="button">
              Delete
            </button>
          </div>
        </li>
      ))}
    </ul>
  );
}

function useWeightedRoundRobinPanelController(props: WeightedRoundRobinPanelProps) {
  const { authToken = "", apiBaseUrl = "", initialStates = [], autoFetch = true } = props;
  const endpointUrl = `${apiBaseUrl}${WEIGHTED_ROUTING_ENDPOINT}`;

  const [uiState, setUiState] = useState<WeightedPanelUiState>(() => ({
    loading: false,
    mutating: false,
    errorMessage: null,
    degradedActive: hasDegradedWeightedState(initialStates),
    items: [...initialStates],
  }));
  const [queueName, setQueueName] = useState<string>("enterprise-inbound");
  const [hostId, setHostId] = useState<string>("host-ae-primary");
  const [slaDeadlineMs, setSlaDeadlineMs] = useState<string>("1200");

  const fetchRecords = useCallback(async (): Promise<void> => {
    setUiState((prev) => reduceWeightedRoutingState(prev, { type: "FETCH_START" }));
    const result = await requestWeightedList(endpointUrl, authToken);
    if (!result.ok) {
      setUiState((prev) =>
        reduceWeightedRoutingState(prev, { type: "FETCH_ERROR", message: result.message })
      );
      return;
    }
    setUiState((prev) => reduceWeightedRoutingState(prev, { type: "FETCH_SUCCESS", items: result.items }));
  }, [authToken, endpointUrl]);

  useEffect(() => {
    if (autoFetch) {
      void fetchRecords();
    }
  }, [autoFetch, fetchRecords]);

  const handleCreate = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const idempotencyKey = createIdempotencyKey("wrr");
    setUiState((prev) => reduceWeightedRoutingState(prev, { type: "MUTATION_START" }));
    const payload = createWeightedRoutingPayload(
      queueName,
      hostId,
      parseSlaDeadlineMs(slaDeadlineMs),
      idempotencyKey
    );
    const result = await requestWeightedMutation(
      endpointUrl,
      "POST",
      buildWeightedRoutingHeaders(authToken, idempotencyKey),
      payload
    );
    if (!result.ok) {
      setUiState((prev) =>
        reduceWeightedRoutingState(prev, { type: "MUTATION_ERROR", message: result.message })
      );
      return;
    }
    const savedItem = result.item;
    if (savedItem) {
      setUiState((prev) => reduceWeightedRoutingState(prev, { type: "UPSERT_ITEM", item: savedItem }));
      return;
    }
    await fetchRecords();
  };

  const handleUpdate = async (item: WeightedRoutingState): Promise<void> => {
    setUiState((prev) => reduceWeightedRoutingState(prev, { type: "MUTATION_START" }));
    const result = await requestWeightedMutation(
      endpointUrl,
      "PATCH",
      buildWeightedRoutingHeaders(authToken),
      {
        id: item.id,
        status: getNextWeightedStatus(item.status),
        expectedVersion: item.version,
        reason: "Operator status update via Alcalen Batch 1 console",
      }
    );
    if (!result.ok) {
      setUiState((prev) =>
        reduceWeightedRoutingState(prev, { type: "MUTATION_ERROR", message: result.message })
      );
      return;
    }
    const savedItem = result.item;
    if (savedItem) {
      setUiState((prev) => reduceWeightedRoutingState(prev, { type: "UPSERT_ITEM", item: savedItem }));
      return;
    }
    await fetchRecords();
  };

  const handleDelete = async (id: string): Promise<void> => {
    setUiState((prev) => reduceWeightedRoutingState(prev, { type: "MUTATION_START" }));
    const deleteUrl = `${endpointUrl}?id=${encodeURIComponent(id)}`;
    const result = await requestWeightedMutation(deleteUrl, "DELETE", buildWeightedRoutingHeaders(authToken));
    if (!result.ok) {
      setUiState((prev) =>
        reduceWeightedRoutingState(prev, { type: "MUTATION_ERROR", message: result.message })
      );
      return;
    }
    setUiState((prev) => reduceWeightedRoutingState(prev, { type: "REMOVE_ITEM", id }));
  };

  return {
    uiState,
    queueName,
    setQueueName,
    hostId,
    setHostId,
    slaDeadlineMs,
    setSlaDeadlineMs,
    fetchRecords,
    handleCreate,
    handleUpdate,
    handleDelete,
  };
}

function WeightedRoundRobinPanel(props: WeightedRoundRobinPanelProps): ReactElement {
  const {
    uiState,
    queueName,
    setQueueName,
    hostId,
    setHostId,
    slaDeadlineMs,
    setSlaDeadlineMs,
    fetchRecords,
    handleCreate,
    handleUpdate,
    handleDelete,
  } = useWeightedRoundRobinPanelController(props);
  return (
    <section
      aria-busy={uiState.loading || uiState.mutating}
      aria-label="Weighted Round-Robin SLA Routing"
      className="alcalen-panel"
      role="region">
      <AlcalenPanelChrome
        degradedActive={uiState.degradedActive}
        degradedMessage="Deterministic weighted routing fallback is active while Cal.com pools recover."
        errorMessage={uiState.errorMessage}
        loading={uiState.loading}
        mutating={uiState.mutating}
        onRefresh={() => void fetchRecords()}
        retryLabel="Retry routing sync"
        title="Weighted Round-Robin & SLA Routing (R18-F01)"
      />
      <form className="alcalen-crud-form" onSubmit={(event) => void handleCreate(event)}>
        <label htmlFor="wrr-queue-name">Queue Name</label>
        <input
          id="wrr-queue-name"
          onChange={(event) => setQueueName(event.target.value)}
          required
          type="text"
          value={queueName}
        />
        <label htmlFor="wrr-host-id">Primary Host ID</label>
        <input
          id="wrr-host-id"
          onChange={(event) => setHostId(event.target.value)}
          required
          type="text"
          value={hostId}
        />
        <label htmlFor="wrr-sla-ms">SLA Deadline (ms)</label>
        <input
          id="wrr-sla-ms"
          min={10}
          onChange={(event) => setSlaDeadlineMs(event.target.value)}
          required
          type="number"
          value={slaDeadlineMs}
        />
        <button disabled={uiState.mutating} type="submit">
          Create Routing Decision
        </button>
      </form>
      {uiState.loading && <p role="status">Loading weighted routing pools and SLA metrics...</p>}
      {!uiState.loading && uiState.items.length === 0 && (
        <p aria-live="polite">No weighted routing decisions recorded for this tenant yet.</p>
      )}
      {!uiState.loading && uiState.items.length > 0 && (
        <WeightedRecordList
          items={uiState.items}
          mutating={uiState.mutating}
          onDelete={(id) => void handleDelete(id)}
          onUpdate={(item) => void handleUpdate(item)}
        />
      )}
    </section>
  );
}

function WeightedRoundRobinPanelWorkspace(scope: TeamScope) {
  return (
    <BookingWorkspace
      scope={scope}
      spec={{
        slug: "weighted",
        title: "Host routing",
        description:
          "Leave the booking UID empty for a preview. A linked request reserves an available host for up to two minutes.",
        submit: "Evaluate routing",
        fields: (
          <>
            <InputField label="Pool name" name="pool" minLength={2} maxLength={120} />
            <InputField label="Host IDs, comma-separated" name="hosts" />
            <InputField label="Host response times in ms, in order" name="times" />
            <InputField label="Target response time in ms" name="target" type="number" min={10} max={60000} />
            <InputField label="Booking UID" name="bookingUid" maxLength={128} required={false} />
          </>
        ),
        payload(form) {
          const ids = hostIds(form);
          const times = field(form, "times").split(",").map(Number);
          if (
            times.length !== ids.length ||
            times.some((value) => !Number.isInteger(value) || value < 10 || value > 60000)
          )
            throw Error("Enter one response time from 10 to 60000 ms per host.");
          return {
            ...optionalBooking(form),
            poolName: field(form, "pool"),
            hosts: ids.map((hostId, i) => ({ hostId, weight: 1, slaResponseMs: times[i] })),
            slaTargetMs: Number(field(form, "target")),
          };
        },
        summary: (data) =>
          String(data.poolName) +
          " · " +
          (data.selectedHostId ? "Host " + String(data.selectedHostId) : "No eligible host") +
          (data.reservation === "held" ? " · Hold expires " + String(data.holdExpiresAt) : " · Preview"),
        edit: (item) =>
          item.config.reservation === "held"
            ? null
            : {
                label: item.status === "PAUSED" ? "Resume" : "Pause",
                changes: { status: item.status === "PAUSED" ? "ACTIVE" : "PAUSED" },
              },
        removeLabel: "Remove or release",
      }}
    />
  );
}
export {
  WEIGHTED_ROUTING_ENDPOINT,
  WeightedRoundRobinPanel,
  buildWeightedRoutingHeaders,
  createWeightedRoutingPayload,
  mapWeightedRoutingHttpError,
  reduceWeightedRoutingState,
};
export type { WeightedPanelAction, WeightedPanelUiState, WeightedRoundRobinPanelProps };

export { WeightedRoundRobinPanelWorkspace };
