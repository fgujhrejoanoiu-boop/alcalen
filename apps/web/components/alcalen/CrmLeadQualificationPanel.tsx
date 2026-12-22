"use client";
import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useState } from "react";
import type {
  CrmLeadQualificationRequest,
  CrmLeadQualificationState,
  CrmProvider,
  LeadQualificationStatus,
} from "../../../../core/crm-synced/crm_synced_instant_lead_qualification_schema";
import { AlcalenPanelChrome } from "./AlcalenPanelChrome";
import { BookingWorkspace, field, InputField, optionalBooking, type TeamScope } from "./BookingWorkspace";

const CRM_LEAD_QUALIFICATION_ENDPOINT = "/api/v2/alcalen/crm-synced-instant-lead-qualification";

interface CrmLeadQualificationPanelProps {
  authToken?: string;
  apiBaseUrl?: string;
  initialLeads?: readonly CrmLeadQualificationState[];
  autoFetch?: boolean;
}

interface CrmLeadPanelUiState {
  loading: boolean;
  mutating: boolean;
  errorMessage: string | null;
  degradedActive: boolean;
  items: CrmLeadQualificationState[];
}

type CrmLeadPanelAction =
  | { type: "FETCH_START" }
  | { type: "FETCH_SUCCESS"; items: CrmLeadQualificationState[] }
  | { type: "FETCH_ERROR"; message: string }
  | { type: "MUTATION_START" }
  | { type: "UPSERT_ITEM"; item: CrmLeadQualificationState }
  | { type: "REMOVE_ITEM"; id: string }
  | { type: "MUTATION_ERROR"; message: string };

function hasDegradedCrmLead(items: readonly CrmLeadQualificationState[]): boolean {
  for (const item of items) {
    if (item.fallbackUsed || item.status === "DEGRADED_FALLBACK") {
      return true;
    }
  }
  return false;
}

function mapCrmLeadHttpError(status: number, serverMessage?: string): string {
  if (status === 401) {
    return "401 Unauthorized: Provide a valid Bearer token or API key for CRM lead qualification.";
  }
  if (status === 403) {
    return "403 Forbidden: Your tenant role lacks permission for CRM lead qualification.";
  }
  if (status === 409) {
    return "409 Conflict: Lead qualification version changed concurrently. Refresh and retry.";
  }
  if (status === 429) {
    return "429 Rate Limited: CRM qualification quota exceeded. Wait briefly before retrying.";
  }
  if (serverMessage && serverMessage.trim().length > 0) {
    return `HTTP ${status}: ${serverMessage.trim()}`;
  }
  return `HTTP ${status}: CRM lead qualification request failed.`;
}

function buildCrmLeadHeaders(authToken?: string, idempotencyKey?: string): Record<string, string> {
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

function createCrmLeadPayload(
  leadEmail: string,
  companyDomain: string,
  crmProvider: CrmProvider,
  minQualificationScore: number,
  idempotencyKey: string
): CrmLeadQualificationRequest {
  return {
    schemaVersion: "internal.core.v1",
    idempotencyKey,
    crmProvider,
    minQualificationScore,
    maxBatchConcurrency: 8,
    lead: {
      leadEmail: leadEmail.trim(),
      companyDomain: companyDomain.trim(),
      employeeCount: 250,
      annualRevenueUsd: 25_000_000,
      intentSignals: ["pricing_page", "demo_request"],
    },
  };
}

function reduceCrmLeadState(state: CrmLeadPanelUiState, action: CrmLeadPanelAction): CrmLeadPanelUiState {
  if (action.type === "FETCH_START") {
    return { ...state, loading: true, errorMessage: null };
  }
  if (action.type === "FETCH_SUCCESS") {
    return {
      loading: false,
      mutating: false,
      errorMessage: null,
      degradedActive: hasDegradedCrmLead(action.items),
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
    const nextItems: CrmLeadQualificationState[] = [];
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
      degradedActive: hasDegradedCrmLead(nextItems),
      items: nextItems,
    };
  }
  if (action.type === "REMOVE_ITEM") {
    const remaining = state.items.filter((item) => item.id !== action.id);
    return {
      loading: false,
      mutating: false,
      errorMessage: null,
      degradedActive: hasDegradedCrmLead(remaining),
      items: remaining,
    };
  }
  return { ...state, mutating: false, errorMessage: action.message };
}

function extractCrmLeadList(body: unknown): CrmLeadQualificationState[] {
  if (Array.isArray(body)) {
    return body as CrmLeadQualificationState[];
  }
  if (typeof body === "object" && body !== null) {
    const record = body as Record<string, unknown>;
    if (Array.isArray(record.data)) {
      return record.data as CrmLeadQualificationState[];
    }
    if (Array.isArray(record.items)) {
      return record.items as CrmLeadQualificationState[];
    }
    if (Array.isArray(record.leads)) {
      return record.leads as CrmLeadQualificationState[];
    }
  }
  return [];
}

function extractCrmLeadItem(body: unknown): CrmLeadQualificationState | null {
  if (typeof body !== "object" || body === null) {
    return null;
  }
  const record = body as Record<string, unknown>;
  if (typeof record.id === "string") {
    return body as CrmLeadQualificationState;
  }
  if (typeof record.data === "object" && record.data !== null) {
    return record.data as CrmLeadQualificationState;
  }
  if (typeof record.state === "object" && record.state !== null) {
    return record.state as CrmLeadQualificationState;
  }
  return null;
}

function extractCrmErrorMessage(body: unknown): string | undefined {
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

function getNextLeadStatus(current: LeadQualificationStatus): "QUALIFIED" | "DISQUALIFIED" {
  if (current === "QUALIFIED") {
    return "DISQUALIFIED";
  }
  return "QUALIFIED";
}

function parseMinScore(raw: string): number {
  const parsed = Number.parseInt(raw, 10);
  if (Number.isNaN(parsed)) {
    return 65;
  }
  return Math.max(1, Math.min(100, parsed));
}

function createCrmIdempotencyKey(): string {
  return `crm-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

async function requestCrmLeadList(
  endpointUrl: string,
  authToken: string
): Promise<{ ok: true; items: CrmLeadQualificationState[] } | { ok: false; message: string }> {
  try {
    const response = await fetch(endpointUrl, {
      method: "GET",
      headers: buildCrmLeadHeaders(authToken),
    });
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      return { ok: false, message: mapCrmLeadHttpError(response.status, extractCrmErrorMessage(body)) };
    }
    return { ok: true, items: extractCrmLeadList(body) };
  } catch {
    return { ok: false, message: "Network error while loading CRM lead qualifications." };
  }
}

async function requestCrmLeadMutation(
  url: string,
  method: "POST" | "PATCH" | "DELETE",
  headers: Record<string, string>,
  payload?: unknown
): Promise<{ ok: true; item: CrmLeadQualificationState | null } | { ok: false; message: string }> {
  try {
    const init: RequestInit = { method, headers };
    if (payload !== undefined) {
      init.body = JSON.stringify(payload);
    }
    const response = await fetch(url, init);
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      return { ok: false, message: mapCrmLeadHttpError(response.status, extractCrmErrorMessage(body)) };
    }
    return { ok: true, item: extractCrmLeadItem(body) };
  } catch {
    return { ok: false, message: "Network error while mutating CRM lead qualification record." };
  }
}

function CrmLeadRecordList(props: {
  items: readonly CrmLeadQualificationState[];
  mutating: boolean;
  onUpdate: (item: CrmLeadQualificationState) => void;
  onDelete: (id: string) => void;
}): ReactElement {
  const { items, mutating, onUpdate, onDelete } = props;
  return (
    <ul aria-live="polite" className="alcalen-record-list">
      {items.map((item) => (
        <li className="alcalen-record-item" key={item.id}>
          <div>
            <strong>{item.qualificationTier}</strong> (Score: {item.leadScore}/100) —{" "}
            <span>{item.status}</span> [{item.crmProvider}] (v{item.version})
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

function useCrmLeadQualificationPanelController(props: CrmLeadQualificationPanelProps) {
  const { authToken = "", apiBaseUrl = "", initialLeads = [], autoFetch = true } = props;
  const endpointUrl = `${apiBaseUrl}${CRM_LEAD_QUALIFICATION_ENDPOINT}`;

  const [uiState, setUiState] = useState<CrmLeadPanelUiState>(() => ({
    loading: false,
    mutating: false,
    errorMessage: null,
    degradedActive: hasDegradedCrmLead(initialLeads),
    items: [...initialLeads],
  }));
  const [leadEmail, setLeadEmail] = useState<string>("vp.sales@acme.example");
  const [companyDomain, setCompanyDomain] = useState<string>("acme.example");
  const [crmProvider, setCrmProvider] = useState<CrmProvider>("SALESFORCE");
  const [minScore, setMinScore] = useState<string>("65");

  const fetchLeads = useCallback(async (): Promise<void> => {
    setUiState((prev) => reduceCrmLeadState(prev, { type: "FETCH_START" }));
    const result = await requestCrmLeadList(endpointUrl, authToken);
    if (!result.ok) {
      setUiState((prev) => reduceCrmLeadState(prev, { type: "FETCH_ERROR", message: result.message }));
      return;
    }
    setUiState((prev) => reduceCrmLeadState(prev, { type: "FETCH_SUCCESS", items: result.items }));
  }, [authToken, endpointUrl]);

  useEffect(() => {
    if (autoFetch) {
      void fetchLeads();
    }
  }, [autoFetch, fetchLeads]);

  const handleCreate = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const idempotencyKey = createCrmIdempotencyKey();
    setUiState((prev) => reduceCrmLeadState(prev, { type: "MUTATION_START" }));
    const payload = createCrmLeadPayload(
      leadEmail,
      companyDomain,
      crmProvider,
      parseMinScore(minScore),
      idempotencyKey
    );
    const result = await requestCrmLeadMutation(
      endpointUrl,
      "POST",
      buildCrmLeadHeaders(authToken, idempotencyKey),
      payload
    );
    if (!result.ok) {
      setUiState((prev) => reduceCrmLeadState(prev, { type: "MUTATION_ERROR", message: result.message }));
      return;
    }
    const savedItem = result.item;
    if (savedItem) {
      setUiState((prev) => reduceCrmLeadState(prev, { type: "UPSERT_ITEM", item: savedItem }));
      return;
    }
    await fetchLeads();
  };

  const handleUpdate = async (item: CrmLeadQualificationState): Promise<void> => {
    setUiState((prev) => reduceCrmLeadState(prev, { type: "MUTATION_START" }));
    const result = await requestCrmLeadMutation(endpointUrl, "PATCH", buildCrmLeadHeaders(authToken), {
      id: item.id,
      status: getNextLeadStatus(item.status),
      expectedVersion: item.version,
      note: "Updated qualification status from Alcalen Batch 1 console",
    });
    if (!result.ok) {
      setUiState((prev) => reduceCrmLeadState(prev, { type: "MUTATION_ERROR", message: result.message }));
      return;
    }
    const savedItem = result.item;
    if (savedItem) {
      setUiState((prev) => reduceCrmLeadState(prev, { type: "UPSERT_ITEM", item: savedItem }));
      return;
    }
    await fetchLeads();
  };

  const handleDelete = async (id: string): Promise<void> => {
    setUiState((prev) => reduceCrmLeadState(prev, { type: "MUTATION_START" }));
    const deleteUrl = `${endpointUrl}?id=${encodeURIComponent(id)}`;
    const result = await requestCrmLeadMutation(deleteUrl, "DELETE", buildCrmLeadHeaders(authToken));
    if (!result.ok) {
      setUiState((prev) => reduceCrmLeadState(prev, { type: "MUTATION_ERROR", message: result.message }));
      return;
    }
    setUiState((prev) => reduceCrmLeadState(prev, { type: "REMOVE_ITEM", id }));
  };

  return {
    uiState,
    leadEmail,
    setLeadEmail,
    companyDomain,
    setCompanyDomain,
    crmProvider,
    setCrmProvider,
    minScore,
    setMinScore,
    fetchLeads,
    handleCreate,
    handleUpdate,
    handleDelete,
  };
}

function CrmLeadQualificationPanel(props: CrmLeadQualificationPanelProps): ReactElement {
  const {
    uiState,
    leadEmail,
    setLeadEmail,
    companyDomain,
    setCompanyDomain,
    crmProvider,
    setCrmProvider,
    minScore,
    setMinScore,
    fetchLeads,
    handleCreate,
    handleUpdate,
    handleDelete,
  } = useCrmLeadQualificationPanelController(props);
  return (
    <section
      aria-busy={uiState.loading || uiState.mutating}
      aria-label="CRM-Synced Instant Lead Qualification"
      className="alcalen-panel"
      role="region">
      <AlcalenPanelChrome
        degradedActive={uiState.degradedActive}
        degradedMessage="Cached deterministic lead scoring is active while external CRM enrichment recovers."
        errorMessage={uiState.errorMessage}
        loading={uiState.loading}
        mutating={uiState.mutating}
        onRefresh={() => void fetchLeads()}
        retryLabel="Retry CRM sync"
        title="CRM-Synced Instant Lead Qualification (R18-F02)"
      />
      <form className="alcalen-crud-form" onSubmit={(event) => void handleCreate(event)}>
        <label htmlFor="crm-lead-email">Lead Email</label>
        <input
          id="crm-lead-email"
          onChange={(event) => setLeadEmail(event.target.value)}
          required
          type="email"
          value={leadEmail}
        />
        <label htmlFor="crm-company-domain">Company Domain</label>
        <input
          id="crm-company-domain"
          onChange={(event) => setCompanyDomain(event.target.value)}
          required
          type="text"
          value={companyDomain}
        />
        <label htmlFor="crm-provider">CRM Provider</label>
        <select
          id="crm-provider"
          onChange={(event) => setCrmProvider(event.target.value as CrmProvider)}
          value={crmProvider}>
          <option value="SALESFORCE">SALESFORCE</option>
          <option value="HUBSPOT">HUBSPOT</option>
          <option value="PIPEDRIVE">PIPEDRIVE</option>
          <option value="INTERNAL">INTERNAL</option>
        </select>
        <label htmlFor="crm-min-score">Min Score (1-100)</label>
        <input
          id="crm-min-score"
          max={100}
          min={1}
          onChange={(event) => setMinScore(event.target.value)}
          required
          type="number"
          value={minScore}
        />
        <button disabled={uiState.mutating} type="submit">
          Qualify Lead
        </button>
      </form>
      {uiState.loading && <p role="status">Syncing CRM account ownership and qualifying leads...</p>}
      {!uiState.loading && uiState.items.length === 0 && (
        <p aria-live="polite">No qualified leads synced for this tenant yet.</p>
      )}
      {!uiState.loading && uiState.items.length > 0 && (
        <CrmLeadRecordList
          items={uiState.items}
          mutating={uiState.mutating}
          onDelete={(id) => void handleDelete(id)}
          onUpdate={(item) => void handleUpdate(item)}
        />
      )}
    </section>
  );
}

function CrmLeadQualificationPanelWorkspace(scope: TeamScope) {
  return (
    <BookingWorkspace
      scope={scope}
      spec={{
        slug: "crm-synced",
        title: "Lead qualification",
        description:
          "Preview the qualification tier or attach a booking and recorded consent for a live HubSpot owner lookup.",
        submit: "Check lead",
        fields: (
          <>
            <InputField label="Business email" name="email" type="email" maxLength={254} />
            <InputField label="Annual contract value in USD" name="value" type="number" min={0} step="0.01" />
            <InputField label="Booking UID" name="bookingUid" maxLength={128} required={false} />
            <InputField
              label="Consent policy version"
              name="consentVersion"
              required={false}
              maxLength={64}
            />
            <label>
              <input name="consent" type="checkbox" /> The contact consented to an owner lookup
            </label>
          </>
        ),
        payload(form) {
          const booking = optionalBooking(form);
          const policy = String(form.get("consentVersion") ?? "").trim();
          const consent = form.has("consent");
          if ((booking.bookingUid || consent) && (!policy || !consent))
            throw Error("Confirm consent and enter its policy version before a live lookup.");
          const leadEmail = field(form, "email");
          return {
            ...booking,
            leadEmail,
            companyDomain: leadEmail.slice(leadEmail.lastIndexOf("@") + 1).toLowerCase(),
            annualContractValueUsd: Number(field(form, "value")),
            crmProvider: "hubspot",
            ...(consent ? { gdprConsentGranted: true, consentVersion: policy } : {}),
          };
        },
        summary: (data) =>
          data.decision === "blocked"
            ? "Consent withdrawn"
            : String(data.companyDomain) +
              " · " +
              String(data.qualificationTier) +
              " · " +
              (data.ownerUserId ? "Owner " + String(data.ownerUserId) : String(data.decision)),
        edit: (item) =>
          item.status === "DISQUALIFIED"
            ? null
            : { label: "Withdraw consent", changes: { gdprConsentGranted: false } },
      }}
    />
  );
}
export {
  CRM_LEAD_QUALIFICATION_ENDPOINT,
  CrmLeadQualificationPanel,
  buildCrmLeadHeaders,
  createCrmLeadPayload,
  mapCrmLeadHttpError,
  reduceCrmLeadState,
};
export type { CrmLeadPanelAction, CrmLeadPanelUiState, CrmLeadQualificationPanelProps };

export { CrmLeadQualificationPanelWorkspace };
