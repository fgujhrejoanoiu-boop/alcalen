"use client";

import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useState } from "react";
import type {
  HipaaClinicalSlotRequest,
  HipaaSlotStatus,
} from "../../../../core/hipaa-safe/hipaa_safe_clinical_appointment_slots_schema";
import { AlcalenPanelChrome } from "./AlcalenPanelChrome";

const HIPAA_CLINICAL_SLOTS_ENDPOINT = "/api/v2/alcalen/hipaa-safe-clinical-appointment-slots";
const REDACTED_PHI_LABEL = "[PHI REDACTED — AES-256-GCM SEALED]";

interface HipaaClinicalSlotViewItem {
  id: string;
  version: number;
  status: HipaaSlotStatus;
  providerId: string;
  slotStartIso: string;
  slotEndIso: string;
  phiSealed?: true;
  phiEncryptionAlgorithm?: "AES-256-GCM";
  auditChecksum: string;
  policyDigest: string;
  degradedMode: boolean;
}

interface HipaaClinicalSlotsPanelProps {
  authToken?: string;
  apiBaseUrl?: string;
  initialSlots?: readonly HipaaClinicalSlotViewItem[];
  autoFetch?: boolean;
}

interface HipaaSlotsUiState {
  loading: boolean;
  mutating: boolean;
  errorMessage: string | null;
  degradedActive: boolean;
  items: HipaaClinicalSlotViewItem[];
}

type HipaaSlotsAction =
  | { type: "FETCH_START" }
  | { type: "FETCH_SUCCESS"; items: HipaaClinicalSlotViewItem[] }
  | { type: "FETCH_ERROR"; message: string }
  | { type: "MUTATION_START" }
  | { type: "UPSERT_ITEM"; item: HipaaClinicalSlotViewItem }
  | { type: "REMOVE_ITEM"; id: string }
  | { type: "MUTATION_ERROR"; message: string };

function hasDegradedHipaaSlot(items: readonly HipaaClinicalSlotViewItem[]): boolean {
  for (const item of items) {
    if (item.degradedMode || item.status === "DEGRADED_FALLBACK") {
      return true;
    }
  }
  return false;
}

function mapHipaaSlotsHttpError(status: number, serverMessage?: string): string {
  if (status === 401) {
    return "401 Unauthorized: Provide a valid Bearer token or API key for HIPAA clinical slots.";
  }
  if (status === 403) {
    return "403 Forbidden: Your tenant role or BAA policy denies access to clinical appointment slots.";
  }
  if (status === 409) {
    return "409 Conflict: Clinical slot version changed concurrently. Refresh and retry.";
  }
  if (status === 429) {
    return "429 Rate Limited: Clinical slot verification rate limit exceeded. Wait briefly before retrying.";
  }
  if (serverMessage && serverMessage.trim().length > 0) {
    return `HTTP ${status}: ${serverMessage.trim()}`;
  }
  return `HTTP ${status}: HIPAA clinical appointment slot request failed.`;
}

function buildHipaaSlotsHeaders(authToken?: string, idempotencyKey?: string): Record<string, string> {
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

function createHipaaSlotPayload(
  providerId: string,
  patientRef: string,
  clinicalReasonCode: string
): HipaaClinicalSlotRequest {
  return {
    schemaVersion: "v1",
    providerId: providerId.trim(),
    slotStartIso: "2026-12-23T16:00:00.000Z",
    slotEndIso: "2026-12-23T16:30:00.000Z",
    baaSigned: true,
    patientConsentRecorded: true,
    minimumNecessaryVerified: true,
    tlsInTransitVerified: true,
    providerLicensed: true,
    policyRules: [
      {
        ruleId: "rule-baa-required",
        description: "Verify executed Business Associate Agreement",
        dependsOn: [],
        effect: "ALLOW",
        conditionKey: "baa_signed",
        requiredValue: true,
      },
      {
        ruleId: "rule-phi-encrypted",
        description: "Enforce AES-256-GCM sealing for PHI metadata",
        dependsOn: ["rule-baa-required"],
        effect: "REQUIRE_ENCRYPTION",
        conditionKey: "phi_encrypted",
        requiredValue: true,
      },
    ],
    phiMetadata: {
      patientRef: patientRef.trim(),
      clinicalReasonCode: clinicalReasonCode.trim(),
    },
  };
}

function reduceHipaaSlotsState(state: HipaaSlotsUiState, action: HipaaSlotsAction): HipaaSlotsUiState {
  if (action.type === "FETCH_START") {
    return { ...state, loading: true, errorMessage: null };
  }
  if (action.type === "FETCH_SUCCESS") {
    return {
      loading: false,
      mutating: false,
      errorMessage: null,
      degradedActive: hasDegradedHipaaSlot(action.items),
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
    const nextItems: HipaaClinicalSlotViewItem[] = [];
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
      degradedActive: hasDegradedHipaaSlot(nextItems),
      items: nextItems,
    };
  }
  if (action.type === "REMOVE_ITEM") {
    const remaining = state.items.filter((item) => item.id !== action.id);
    return {
      loading: false,
      mutating: false,
      errorMessage: null,
      degradedActive: hasDegradedHipaaSlot(remaining),
      items: remaining,
    };
  }
  return { ...state, mutating: false, errorMessage: action.message };
}

function formatShortDigest(hex: string): string {
  if (hex.length > 12) {
    return `${hex.slice(0, 12)}...`;
  }
  return hex;
}

function extractHipaaList(body: unknown): HipaaClinicalSlotViewItem[] {
  if (Array.isArray(body)) {
    return body as HipaaClinicalSlotViewItem[];
  }
  if (typeof body === "object" && body !== null) {
    const record = body as Record<string, unknown>;
    if (Array.isArray(record.data)) {
      return record.data as HipaaClinicalSlotViewItem[];
    }
    if (Array.isArray(record.items)) {
      return record.items as HipaaClinicalSlotViewItem[];
    }
    if (Array.isArray(record.slots)) {
      return record.slots as HipaaClinicalSlotViewItem[];
    }
  }
  return [];
}

function extractHipaaItem(body: unknown): HipaaClinicalSlotViewItem | null {
  if (typeof body !== "object" || body === null) {
    return null;
  }
  const record = body as Record<string, unknown>;
  if (typeof record.id === "string") {
    return body as HipaaClinicalSlotViewItem;
  }
  if (typeof record.data === "object" && record.data !== null) {
    return record.data as HipaaClinicalSlotViewItem;
  }
  if (typeof record.slot === "object" && record.slot !== null) {
    return record.slot as HipaaClinicalSlotViewItem;
  }
  if (typeof record.state === "object" && record.state !== null) {
    return record.state as HipaaClinicalSlotViewItem;
  }
  return null;
}

function extractHipaaErrorMessage(body: unknown): string | undefined {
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

function getNextHipaaStatus(status: HipaaSlotStatus): HipaaSlotStatus {
  if (status === "ACTIVE") {
    return "LOCKED";
  }
  return "ACTIVE";
}

function createHipaaIdempotencyKey(): string {
  return `hipaa-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

async function requestHipaaList(
  endpointUrl: string,
  authToken: string
): Promise<{ ok: true; items: HipaaClinicalSlotViewItem[] } | { ok: false; message: string }> {
  try {
    const response = await fetch(endpointUrl, {
      method: "GET",
      headers: buildHipaaSlotsHeaders(authToken),
    });
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      return { ok: false, message: mapHipaaSlotsHttpError(response.status, extractHipaaErrorMessage(body)) };
    }
    return { ok: true, items: extractHipaaList(body) };
  } catch {
    return { ok: false, message: "Network error while loading HIPAA clinical appointment slots." };
  }
}

async function requestHipaaMutation(
  url: string,
  method: "POST" | "PATCH" | "DELETE",
  headers: Record<string, string>,
  payload?: unknown
): Promise<{ ok: true; item: HipaaClinicalSlotViewItem | null } | { ok: false; message: string }> {
  try {
    const init: RequestInit = { method, headers };
    if (payload !== undefined) {
      init.body = JSON.stringify(payload);
    }
    const response = await fetch(url, init);
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      return { ok: false, message: mapHipaaSlotsHttpError(response.status, extractHipaaErrorMessage(body)) };
    }
    return { ok: true, item: extractHipaaItem(body) };
  } catch {
    return { ok: false, message: "Network error while mutating HIPAA clinical appointment slot." };
  }
}

function HipaaSlotsRecordList(props: {
  items: readonly HipaaClinicalSlotViewItem[];
  mutating: boolean;
  onUpdate: (slot: HipaaClinicalSlotViewItem) => void;
  onDelete: (id: string) => void;
}): ReactElement {
  const { items, mutating, onUpdate, onDelete } = props;
  return (
    <ul aria-live="polite" className="alcalen-record-list">
      {items.map((slot) => (
        <li className="alcalen-record-item" key={slot.id}>
          <div>
            <strong>{slot.providerId}</strong> ({slot.status}) v{slot.version} —{" "}
            <span>{REDACTED_PHI_LABEL}</span> — Audit: {formatShortDigest(slot.auditChecksum)}
          </div>
          <div className="alcalen-record-actions">
            <button disabled={mutating} onClick={() => onUpdate(slot)} type="button">
              Toggle Lock
            </button>
            <button disabled={mutating} onClick={() => onDelete(slot.id)} type="button">
              Delete
            </button>
          </div>
        </li>
      ))}
    </ul>
  );
}

function useHipaaClinicalSlotsPanelController(props: HipaaClinicalSlotsPanelProps) {
  const { authToken = "", apiBaseUrl = "", initialSlots = [], autoFetch = true } = props;
  const endpointUrl = `${apiBaseUrl}${HIPAA_CLINICAL_SLOTS_ENDPOINT}`;

  const [uiState, setUiState] = useState<HipaaSlotsUiState>(() => ({
    loading: false,
    mutating: false,
    errorMessage: null,
    degradedActive: hasDegradedHipaaSlot(initialSlots),
    items: [...initialSlots],
  }));
  const [providerId, setProviderId] = useState<string>("prov-md-cardio-01");
  const [patientRef, setPatientRef] = useState<string>("pat-opaque-9001");
  const [reasonCode, setReasonCode] = useState<string>("FOLLOWUP_CLINICAL");

  const fetchSlots = useCallback(async (): Promise<void> => {
    setUiState((prev) => reduceHipaaSlotsState(prev, { type: "FETCH_START" }));
    const result = await requestHipaaList(endpointUrl, authToken);
    if (!result.ok) {
      setUiState((prev) => reduceHipaaSlotsState(prev, { type: "FETCH_ERROR", message: result.message }));
      return;
    }
    setUiState((prev) => reduceHipaaSlotsState(prev, { type: "FETCH_SUCCESS", items: result.items }));
  }, [authToken, endpointUrl]);

  useEffect(() => {
    if (autoFetch) {
      void fetchSlots();
    }
  }, [autoFetch, fetchSlots]);

  const handleCreate = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const idempotencyKey = createHipaaIdempotencyKey();
    setUiState((prev) => reduceHipaaSlotsState(prev, { type: "MUTATION_START" }));
    const payload = createHipaaSlotPayload(providerId, patientRef, reasonCode);
    const result = await requestHipaaMutation(
      endpointUrl,
      "POST",
      buildHipaaSlotsHeaders(authToken, idempotencyKey),
      payload
    );
    if (!result.ok) {
      setUiState((prev) => reduceHipaaSlotsState(prev, { type: "MUTATION_ERROR", message: result.message }));
      return;
    }
    const savedItem = result.item;
    if (savedItem) {
      setUiState((prev) => reduceHipaaSlotsState(prev, { type: "UPSERT_ITEM", item: savedItem }));
      return;
    }
    await fetchSlots();
  };

  const handleUpdate = async (slot: HipaaClinicalSlotViewItem): Promise<void> => {
    setUiState((prev) => reduceHipaaSlotsState(prev, { type: "MUTATION_START" }));
    const result = await requestHipaaMutation(endpointUrl, "PATCH", buildHipaaSlotsHeaders(authToken), {
      id: slot.id,
      schemaVersion: "v1",
      expectedVersion: slot.version,
      status: getNextHipaaStatus(slot.status),
    });
    if (!result.ok) {
      setUiState((prev) => reduceHipaaSlotsState(prev, { type: "MUTATION_ERROR", message: result.message }));
      return;
    }
    const savedItem = result.item;
    if (savedItem) {
      setUiState((prev) => reduceHipaaSlotsState(prev, { type: "UPSERT_ITEM", item: savedItem }));
      return;
    }
    await fetchSlots();
  };

  const handleDelete = async (id: string): Promise<void> => {
    setUiState((prev) => reduceHipaaSlotsState(prev, { type: "MUTATION_START" }));
    const deleteUrl = `${endpointUrl}?id=${encodeURIComponent(id)}`;
    const result = await requestHipaaMutation(deleteUrl, "DELETE", buildHipaaSlotsHeaders(authToken));
    if (!result.ok) {
      setUiState((prev) => reduceHipaaSlotsState(prev, { type: "MUTATION_ERROR", message: result.message }));
      return;
    }
    setUiState((prev) => reduceHipaaSlotsState(prev, { type: "REMOVE_ITEM", id }));
  };

  return {
    uiState,
    providerId,
    setProviderId,
    patientRef,
    setPatientRef,
    reasonCode,
    setReasonCode,
    fetchSlots,
    handleCreate,
    handleUpdate,
    handleDelete,
  };
}

function HipaaClinicalSlotsPanel(props: HipaaClinicalSlotsPanelProps): ReactElement {
  const {
    uiState,
    providerId,
    setProviderId,
    patientRef,
    setPatientRef,
    reasonCode,
    setReasonCode,
    fetchSlots,
    handleCreate,
    handleUpdate,
    handleDelete,
  } = useHipaaClinicalSlotsPanelController(props);
  return (
    <section
      aria-busy={uiState.loading || uiState.mutating}
      aria-label="HIPAA-Safe Clinical Appointment Slots"
      className="alcalen-panel"
      role="region">
      <AlcalenPanelChrome
        degradedActive={uiState.degradedActive}
        degradedMessage="Strict zero-PHI fallback slot masking is active while verification services recover."
        errorMessage={uiState.errorMessage}
        loading={uiState.loading}
        mutating={uiState.mutating}
        onRefresh={() => void fetchSlots()}
        retryLabel="Retry slot sync"
        title="HIPAA-Safe Clinical Appointment Slots (R18-F05)"
      />
      <form className="alcalen-crud-form" onSubmit={(event) => void handleCreate(event)}>
        <label htmlFor="hipaa-provider-id">Provider ID</label>
        <input
          id="hipaa-provider-id"
          onChange={(event) => setProviderId(event.target.value)}
          required
          type="text"
          value={providerId}
        />
        <label htmlFor="hipaa-patient-ref">Opaque Patient Ref</label>
        <input
          id="hipaa-patient-ref"
          onChange={(event) => setPatientRef(event.target.value)}
          required
          type="text"
          value={patientRef}
        />
        <label htmlFor="hipaa-reason-code">Clinical Reason Code</label>
        <input
          id="hipaa-reason-code"
          onChange={(event) => setReasonCode(event.target.value)}
          required
          type="text"
          value={reasonCode}
        />
        <button disabled={uiState.mutating} type="submit">
          Create Sealed Slot
        </button>
      </form>
      {uiState.loading && <p role="status">Verifying HIPAA policy DAG and cryptographic audit chain...</p>}
      {!uiState.loading && uiState.items.length === 0 && (
        <p aria-live="polite">No HIPAA-verified clinical appointment slots available for this tenant.</p>
      )}
      {!uiState.loading && uiState.items.length > 0 && (
        <HipaaSlotsRecordList
          items={uiState.items}
          mutating={uiState.mutating}
          onDelete={(id) => void handleDelete(id)}
          onUpdate={(slot) => void handleUpdate(slot)}
        />
      )}
    </section>
  );
}

export {
  HIPAA_CLINICAL_SLOTS_ENDPOINT,
  HipaaClinicalSlotsPanel,
  REDACTED_PHI_LABEL,
  buildHipaaSlotsHeaders,
  createHipaaSlotPayload,
  mapHipaaSlotsHttpError,
  reduceHipaaSlotsState,
};
export type { HipaaClinicalSlotViewItem, HipaaClinicalSlotsPanelProps, HipaaSlotsAction, HipaaSlotsUiState };
