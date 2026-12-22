"use client";
import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useState } from "react";
import type {
  MultiHostPanelRequest,
  MultiHostPanelState,
} from "../../../../core/multi-host/multi_host_collective_panel_booking_schema";
import { AlcalenPanelChrome } from "./AlcalenPanelChrome";
import {
  BookingWorkspace,
  field,
  hostIds,
  InputField,
  optionalBooking,
  type TeamScope,
} from "./BookingWorkspace";

const MULTI_HOST_PANEL_ENDPOINT = "/api/v2/alcalen/multi-host-collective-panel-booking";

interface MultiHostPanelBookingPanelProps {
  authToken?: string;
  apiBaseUrl?: string;
  initialPanels?: readonly MultiHostPanelState[];
  autoFetch?: boolean;
}

interface MultiHostPanelUiState {
  loading: boolean;
  mutating: boolean;
  errorMessage: string | null;
  degradedActive: boolean;
  items: MultiHostPanelState[];
}

type MultiHostPanelAction =
  | { type: "FETCH_START" }
  | { type: "FETCH_SUCCESS"; items: MultiHostPanelState[] }
  | { type: "FETCH_ERROR"; message: string }
  | { type: "MUTATION_START" }
  | { type: "UPSERT_ITEM"; item: MultiHostPanelState }
  | { type: "REMOVE_ITEM"; id: string }
  | { type: "MUTATION_ERROR"; message: string };

function hasDegradedMultiHostPanel(items: readonly MultiHostPanelState[]): boolean {
  for (const item of items) {
    if (item.status === "DEGRADED_FALLBACK" || item.payload.degradedMode) {
      return true;
    }
  }
  return false;
}

function mapMultiHostHttpError(status: number, serverMessage?: string): string {
  if (status === 401) {
    return "401 Unauthorized: Provide a valid Bearer token or API key for multi-host panel booking.";
  }
  if (status === 403) {
    return "403 Forbidden: Your tenant role lacks permission for collective panel booking.";
  }
  if (status === 409) {
    return "409 Conflict: Panel Lamport version changed concurrently. Refresh and retry.";
  }
  if (status === 429) {
    return "429 Rate Limited: Too many panel synchronization requests. Wait briefly before retrying.";
  }
  if (serverMessage && serverMessage.trim().length > 0) {
    return `HTTP ${status}: ${serverMessage.trim()}`;
  }
  return `HTTP ${status}: Multi-host panel booking request failed.`;
}

function buildMultiHostHeaders(authToken?: string, idempotencyKey?: string): Record<string, string> {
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

function createMultiHostPayload(
  panelName: string,
  eventTypeSlug: string,
  slotDurationMinutes: number,
  idempotencyKey: string
): MultiHostPanelRequest {
  const startIso = "2026-12-20T14:00:00.000Z";
  const endIso = "2026-12-20T18:00:00.000Z";
  return {
    schemaVersion: "internal.core.v1",
    idempotencyKey,
    panelName: panelName.trim(),
    eventTypeSlug: eventTypeSlug.trim(),
    windowStartIso: startIso,
    windowEndIso: endIso,
    slotDurationMinutes,
    bufferBeforeMinutes: 0,
    bufferAfterMinutes: 0,
    hosts: [
      {
        hostId: "host-panel-lead",
        displayName: "Panel Lead",
        role: "LEAD",
        required: true,
        timezone: "UTC",
        availableSlots: [{ startIso, endIso }],
      },
      {
        hostId: "host-panel-specialist",
        displayName: "Technical Specialist",
        role: "SPECIALIST",
        required: true,
        timezone: "UTC",
        availableSlots: [{ startIso, endIso }],
      },
    ],
    lamportClock: 1,
    vectorClock: { "web-ui": 1 },
  };
}

function reduceMultiHostState(
  state: MultiHostPanelUiState,
  action: MultiHostPanelAction
): MultiHostPanelUiState {
  if (action.type === "FETCH_START") {
    return { ...state, loading: true, errorMessage: null };
  }
  if (action.type === "FETCH_SUCCESS") {
    return {
      loading: false,
      mutating: false,
      errorMessage: null,
      degradedActive: hasDegradedMultiHostPanel(action.items),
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
    const nextItems: MultiHostPanelState[] = [];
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
      degradedActive: hasDegradedMultiHostPanel(nextItems),
      items: nextItems,
    };
  }
  if (action.type === "REMOVE_ITEM") {
    const remaining = state.items.filter((item) => item.id !== action.id);
    return {
      loading: false,
      mutating: false,
      errorMessage: null,
      degradedActive: hasDegradedMultiHostPanel(remaining),
      items: remaining,
    };
  }
  return { ...state, mutating: false, errorMessage: action.message };
}

function extractMultiHostList(body: unknown): MultiHostPanelState[] {
  if (Array.isArray(body)) {
    return body as MultiHostPanelState[];
  }
  if (typeof body === "object" && body !== null) {
    const record = body as Record<string, unknown>;
    if (Array.isArray(record.data)) {
      return record.data as MultiHostPanelState[];
    }
    if (Array.isArray(record.items)) {
      return record.items as MultiHostPanelState[];
    }
    if (Array.isArray(record.panels)) {
      return record.panels as MultiHostPanelState[];
    }
  }
  return [];
}

function extractMultiHostItem(body: unknown): MultiHostPanelState | null {
  if (typeof body !== "object" || body === null) {
    return null;
  }
  const record = body as Record<string, unknown>;
  if (typeof record.id === "string") {
    return body as MultiHostPanelState;
  }
  if (typeof record.data === "object" && record.data !== null) {
    return record.data as MultiHostPanelState;
  }
  if (typeof record.state === "object" && record.state !== null) {
    return record.state as MultiHostPanelState;
  }
  return null;
}

function extractMultiHostErrorMessage(body: unknown): string | undefined {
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

function parseSlotDuration(raw: string): number {
  const parsed = Number.parseInt(raw, 10);
  if (Number.isNaN(parsed)) {
    return 45;
  }
  return Math.max(15, Math.min(480, parsed));
}

function createMultiHostKey(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

async function requestMultiHostList(
  endpointUrl: string,
  authToken: string
): Promise<{ ok: true; items: MultiHostPanelState[] } | { ok: false; message: string }> {
  try {
    const response = await fetch(endpointUrl, {
      method: "GET",
      headers: buildMultiHostHeaders(authToken),
    });
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      return {
        ok: false,
        message: mapMultiHostHttpError(response.status, extractMultiHostErrorMessage(body)),
      };
    }
    return { ok: true, items: extractMultiHostList(body) };
  } catch {
    return { ok: false, message: "Network error while synchronizing multi-host collective panels." };
  }
}

async function requestMultiHostMutation(
  url: string,
  method: "POST" | "PATCH" | "DELETE",
  headers: Record<string, string>,
  payload?: unknown
): Promise<{ ok: true; item: MultiHostPanelState | null } | { ok: false; message: string }> {
  try {
    const init: RequestInit = { method, headers };
    if (payload !== undefined) {
      init.body = JSON.stringify(payload);
    }
    const response = await fetch(url, init);
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      return {
        ok: false,
        message: mapMultiHostHttpError(response.status, extractMultiHostErrorMessage(body)),
      };
    }
    return { ok: true, item: extractMultiHostItem(body) };
  } catch {
    return { ok: false, message: "Network error while mutating multi-host panel session." };
  }
}

function MultiHostRecordList(props: {
  items: readonly MultiHostPanelState[];
  mutating: boolean;
  onUpdate: (item: MultiHostPanelState) => void;
  onDelete: (id: string) => void;
}): ReactElement {
  const { items, mutating, onUpdate, onDelete } = props;
  return (
    <ul aria-live="polite" className="alcalen-record-list">
      {items.map((item) => (
        <li className="alcalen-record-item" key={item.id}>
          <div>
            <strong>{item.payload.panelName}</strong> — <span>{item.status}</span> (v{item.version}, Lamport{" "}
            {item.lamportClock}, {item.payload.hosts.length} hosts, {item.payload.collectiveSlots.length}{" "}
            slots)
          </div>
          <div className="alcalen-record-actions">
            <button disabled={mutating} onClick={() => onUpdate(item)} type="button">
              Compact Snapshot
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

function useMultiHostPanelBookingPanelController(props: MultiHostPanelBookingPanelProps) {
  const { authToken = "", apiBaseUrl = "", initialPanels = [], autoFetch = true } = props;
  const endpointUrl = `${apiBaseUrl}${MULTI_HOST_PANEL_ENDPOINT}`;

  const [uiState, setUiState] = useState<MultiHostPanelUiState>(() => ({
    loading: false,
    mutating: false,
    errorMessage: null,
    degradedActive: hasDegradedMultiHostPanel(initialPanels),
    items: [...initialPanels],
  }));
  const [panelName, setPanelName] = useState<string>("Executive Technical Panel");
  const [eventTypeSlug, setEventTypeSlug] = useState<string>("exec-tech-panel");
  const [slotDuration, setSlotDuration] = useState<string>("45");

  const fetchPanels = useCallback(async (): Promise<void> => {
    setUiState((prev) => reduceMultiHostState(prev, { type: "FETCH_START" }));
    const result = await requestMultiHostList(endpointUrl, authToken);
    if (!result.ok) {
      setUiState((prev) => reduceMultiHostState(prev, { type: "FETCH_ERROR", message: result.message }));
      return;
    }
    setUiState((prev) => reduceMultiHostState(prev, { type: "FETCH_SUCCESS", items: result.items }));
  }, [authToken, endpointUrl]);

  useEffect(() => {
    if (autoFetch) {
      void fetchPanels();
    }
  }, [autoFetch, fetchPanels]);

  const handleCreate = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const idempotencyKey = createMultiHostKey("mhp");
    setUiState((prev) => reduceMultiHostState(prev, { type: "MUTATION_START" }));
    const payload = createMultiHostPayload(
      panelName,
      eventTypeSlug,
      parseSlotDuration(slotDuration),
      idempotencyKey
    );
    const result = await requestMultiHostMutation(
      endpointUrl,
      "POST",
      buildMultiHostHeaders(authToken, idempotencyKey),
      payload
    );
    if (!result.ok) {
      setUiState((prev) => reduceMultiHostState(prev, { type: "MUTATION_ERROR", message: result.message }));
      return;
    }
    const savedItem = result.item;
    if (savedItem) {
      setUiState((prev) => reduceMultiHostState(prev, { type: "UPSERT_ITEM", item: savedItem }));
      return;
    }
    await fetchPanels();
  };

  const handleCompactUpdate = async (item: MultiHostPanelState): Promise<void> => {
    setUiState((prev) => reduceMultiHostState(prev, { type: "MUTATION_START" }));
    const nextClock = item.lamportClock + 1;
    const result = await requestMultiHostMutation(endpointUrl, "PATCH", buildMultiHostHeaders(authToken), {
      schemaVersion: "internal.core.v1",
      id: item.id,
      expectedVersion: item.version,
      deltaId: createMultiHostKey("delta"),
      originNodeId: "alcalen-web-console",
      lamportClock: nextClock,
      vectorClock: { ...item.payload.vectorClock, "alcalen-web-console": nextClock },
      operation: "COMPACT_SNAPSHOT",
    });
    if (!result.ok) {
      setUiState((prev) => reduceMultiHostState(prev, { type: "MUTATION_ERROR", message: result.message }));
      return;
    }
    const savedItem = result.item;
    if (savedItem) {
      setUiState((prev) => reduceMultiHostState(prev, { type: "UPSERT_ITEM", item: savedItem }));
      return;
    }
    await fetchPanels();
  };

  const handleDelete = async (id: string): Promise<void> => {
    setUiState((prev) => reduceMultiHostState(prev, { type: "MUTATION_START" }));
    const deleteUrl = `${endpointUrl}?id=${encodeURIComponent(id)}`;
    const result = await requestMultiHostMutation(deleteUrl, "DELETE", buildMultiHostHeaders(authToken));
    if (!result.ok) {
      setUiState((prev) => reduceMultiHostState(prev, { type: "MUTATION_ERROR", message: result.message }));
      return;
    }
    setUiState((prev) => reduceMultiHostState(prev, { type: "REMOVE_ITEM", id }));
  };

  return {
    uiState,
    panelName,
    setPanelName,
    eventTypeSlug,
    setEventTypeSlug,
    slotDuration,
    setSlotDuration,
    fetchPanels,
    handleCreate,
    handleCompactUpdate,
    handleDelete,
  };
}

function MultiHostPanelBookingPanel(props: MultiHostPanelBookingPanelProps): ReactElement {
  const {
    uiState,
    panelName,
    setPanelName,
    eventTypeSlug,
    setEventTypeSlug,
    slotDuration,
    setSlotDuration,
    fetchPanels,
    handleCreate,
    handleCompactUpdate,
    handleDelete,
  } = useMultiHostPanelBookingPanelController(props);
  return (
    <section
      aria-busy={uiState.loading || uiState.mutating}
      aria-label="Multi-Host Collective Panel Booking"
      className="alcalen-panel"
      role="region">
      <AlcalenPanelChrome
        degradedActive={uiState.degradedActive}
        degradedMessage="Deterministic Lamport-clock snapshot reconciliation is active while live mesh recovers."
        errorMessage={uiState.errorMessage}
        loading={uiState.loading}
        mutating={uiState.mutating}
        onRefresh={() => void fetchPanels()}
        retryLabel="Retry panel sync"
        title="Multi-Host Collective & Panel Booking (R18-F03)"
      />
      <form className="alcalen-crud-form" onSubmit={(event) => void handleCreate(event)}>
        <label htmlFor="mhp-panel-name">Panel Name</label>
        <input
          id="mhp-panel-name"
          onChange={(event) => setPanelName(event.target.value)}
          required
          type="text"
          value={panelName}
        />
        <label htmlFor="mhp-event-slug">Event Type Slug</label>
        <input
          id="mhp-event-slug"
          onChange={(event) => setEventTypeSlug(event.target.value)}
          required
          type="text"
          value={eventTypeSlug}
        />
        <label htmlFor="mhp-slot-duration">Slot Duration (min)</label>
        <input
          id="mhp-slot-duration"
          max={480}
          min={15}
          onChange={(event) => setSlotDuration(event.target.value)}
          required
          type="number"
          value={slotDuration}
        />
        <button disabled={uiState.mutating} type="submit">
          Create Collective Panel
        </button>
      </form>
      {uiState.loading && (
        <p role="status">Synchronizing multi-host collective availability and Lamport state...</p>
      )}
      {!uiState.loading && uiState.items.length === 0 && (
        <p aria-live="polite">No collective panel booking sessions are active for this workspace.</p>
      )}
      {!uiState.loading && uiState.items.length > 0 && (
        <MultiHostRecordList
          items={uiState.items}
          mutating={uiState.mutating}
          onDelete={(id) => void handleDelete(id)}
          onUpdate={(item) => void handleCompactUpdate(item)}
        />
      )}
    </section>
  );
}

function MultiHostPanelBookingPanelWorkspace(scope: TeamScope) {
  return (
    <BookingWorkspace
      scope={scope}
      spec={{
        slug: "multi-host",
        title: "Panel availability",
        description:
          "Check a quorum or place a short hold on all participating hosts. Invitations require confirmed availability.",
        submit: "Evaluate panel",
        fields: (
          <>
            <InputField label="Panel name" name="panel" minLength={2} maxLength={120} />
            <InputField label="Host IDs, comma-separated" name="hosts" />
            <InputField label="Required hosts" name="quorum" type="number" min={1} max={50} />
            <InputField label="Booking UID" name="bookingUid" maxLength={128} required={false} />
          </>
        ),
        payload(form) {
          const ids = hostIds(form, 2);
          const required = Number(field(form, "quorum"));
          if (required > ids.length) throw Error("Quorum cannot exceed the host count.");
          return {
            ...optionalBooking(form),
            panelName: field(form, "panel"),
            hostIds: ids,
            quorumRequired: required,
          };
        },
        summary: (data) =>
          String(data.panelName) +
          " · " +
          (data.quorumSatisfied ? "Quorum met" : "Insufficient hosts") +
          (data.reservation === "held" ? " · Hold expires " + String(data.holdExpiresAt) : " · Preview"),
        removeLabel: "Remove or release",
      }}
    />
  );
}
export {
  MULTI_HOST_PANEL_ENDPOINT,
  MultiHostPanelBookingPanel,
  buildMultiHostHeaders,
  createMultiHostPayload,
  mapMultiHostHttpError,
  reduceMultiHostState,
};
export type { MultiHostPanelAction, MultiHostPanelBookingPanelProps, MultiHostPanelUiState };

export { MultiHostPanelBookingPanelWorkspace };
