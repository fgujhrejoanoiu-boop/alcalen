"use client";
import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useState } from "react";
import type {
  PaymentGatedPatch,
  PaymentGatedRequest,
  PaymentGatedState,
} from "../../../../core/payment-gated/payment_gated_consultations_no_show_schema";
import { AlcalenPanelChrome } from "./AlcalenPanelChrome";
import { BookingWorkspace, field, InputField, type TeamScope } from "./BookingWorkspace";

const PAYMENT_GATED_ENDPOINT = "/api/v2/alcalen/payment-gated-consultations-no-show";

interface PaymentGatedConsultationPanelProps {
  authToken?: string;
  apiBaseUrl?: string;
  initialStates?: readonly PaymentGatedState[];
  autoFetch?: boolean;
}

interface PaymentGatedPanelUiState {
  loading: boolean;
  mutating: boolean;
  errorMessage: string | null;
  degradedActive: boolean;
  items: PaymentGatedState[];
}

type PaymentGatedPanelAction =
  | { type: "FETCH_START" }
  | { type: "FETCH_SUCCESS"; items: PaymentGatedState[] }
  | { type: "FETCH_ERROR"; message: string }
  | { type: "MUTATION_START" }
  | { type: "UPSERT_ITEM"; item: PaymentGatedState }
  | { type: "REMOVE_ITEM"; id: string }
  | { type: "MUTATION_ERROR"; message: string };

function hasDegradedPaymentState(items: readonly PaymentGatedState[]): boolean {
  for (const item of items) {
    if (item.status === "DEGRADED_FALLBACK" || item.payloadJson.assessment.degradedFallback) {
      return true;
    }
  }
  return false;
}

function mapPaymentGatedHttpError(status: number, serverMessage?: string): string {
  if (status === 401) {
    return "401 Unauthorized: Provide a valid Bearer token or API key for payment-gated consultations.";
  }
  if (status === 403) {
    return "403 Forbidden: Your tenant role lacks permission for consultation payment holds.";
  }
  if (status === 409) {
    return "409 Conflict: Payment hold version changed concurrently. Refresh and retry.";
  }
  if (status === 429) {
    return "429 Rate Limited: Too many payment assessment requests. Wait briefly before retrying.";
  }
  if (serverMessage && serverMessage.trim().length > 0) {
    return `HTTP ${status}: ${serverMessage.trim()}`;
  }
  return `HTTP ${status}: Payment-gated consultation request failed.`;
}

function buildPaymentGatedHeaders(authToken?: string, idempotencyKey?: string): Record<string, string> {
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

function createPaymentGatedPayload(
  bookingId: string,
  attendeeId: string,
  consultationFeeCents: number,
  currency: string,
  idempotencyKey: string
): PaymentGatedRequest {
  return {
    schemaVersion: "1.0",
    idempotencyKey,
    consultation: {
      bookingId: bookingId.trim(),
      attendeeId: attendeeId.trim(),
      consultationType: "strategy_consultation",
      scheduledStartIso: "2026-12-22T15:00:00.000Z",
      leadTimeHours: 48,
      durationMinutes: 60,
      consultationFeeCents,
      currency: currency.trim().toUpperCase(),
      timezoneMismatchHours: 2,
    },
    attendeeHistory: {
      priorBookingsCount: 2,
      priorNoShowsCount: 0,
      priorLateCancellationsCount: 0,
      accountAgeDays: 180,
      verifiedPaymentMethod: true,
      domainTrustTier: "TRUSTED",
    },
  };
}

function reducePaymentGatedState(
  state: PaymentGatedPanelUiState,
  action: PaymentGatedPanelAction
): PaymentGatedPanelUiState {
  if (action.type === "FETCH_START") {
    return { ...state, loading: true, errorMessage: null };
  }
  if (action.type === "FETCH_SUCCESS") {
    return {
      loading: false,
      mutating: false,
      errorMessage: null,
      degradedActive: hasDegradedPaymentState(action.items),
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
    const nextItems: PaymentGatedState[] = [];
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
      degradedActive: hasDegradedPaymentState(nextItems),
      items: nextItems,
    };
  }
  if (action.type === "REMOVE_ITEM") {
    const remaining = state.items.filter((item) => item.id !== action.id);
    return {
      loading: false,
      mutating: false,
      errorMessage: null,
      degradedActive: hasDegradedPaymentState(remaining),
      items: remaining,
    };
  }
  return { ...state, mutating: false, errorMessage: action.message };
}

function extractPaymentList(body: unknown): PaymentGatedState[] {
  if (Array.isArray(body)) {
    return body as PaymentGatedState[];
  }
  if (typeof body === "object" && body !== null) {
    const record = body as Record<string, unknown>;
    if (Array.isArray(record.data)) {
      return record.data as PaymentGatedState[];
    }
    if (Array.isArray(record.items)) {
      return record.items as PaymentGatedState[];
    }
    if (Array.isArray(record.states)) {
      return record.states as PaymentGatedState[];
    }
  }
  return [];
}

function extractPaymentItem(body: unknown): PaymentGatedState | null {
  if (typeof body !== "object" || body === null) {
    return null;
  }
  const record = body as Record<string, unknown>;
  if (typeof record.id === "string") {
    return body as PaymentGatedState;
  }
  if (typeof record.data === "object" && record.data !== null) {
    return record.data as PaymentGatedState;
  }
  if (typeof record.state === "object" && record.state !== null) {
    return record.state as PaymentGatedState;
  }
  return null;
}

function extractPaymentErrorMessage(body: unknown): string | undefined {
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

function formatMoney(amountCents: number, currency: string): string {
  const majorUnits = (amountCents / 100).toFixed(2);
  return `${currency} ${majorUnits}`;
}

function parseFeeCents(raw: string): number {
  const parsed = Number.parseInt(raw, 10);
  if (Number.isNaN(parsed)) {
    return 15000;
  }
  return Math.max(0, Math.min(100_000_000, parsed));
}

function getNextHoldAction(status: PaymentGatedState["status"]): PaymentGatedPatch["action"] {
  if (status === "HOLD_AUTHORIZED") {
    return "RELEASE_HOLD";
  }
  return "AUTHORIZE_HOLD";
}

function createPaymentIdempotencyKey(): string {
  return `pgc-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

async function requestPaymentList(
  endpointUrl: string,
  authToken: string
): Promise<{ ok: true; items: PaymentGatedState[] } | { ok: false; message: string }> {
  try {
    const response = await fetch(endpointUrl, {
      method: "GET",
      headers: buildPaymentGatedHeaders(authToken),
    });
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      return {
        ok: false,
        message: mapPaymentGatedHttpError(response.status, extractPaymentErrorMessage(body)),
      };
    }
    return { ok: true, items: extractPaymentList(body) };
  } catch {
    return { ok: false, message: "Network error while loading payment-gated consultation assessments." };
  }
}

async function requestPaymentMutation(
  url: string,
  method: "POST" | "PATCH" | "DELETE",
  headers: Record<string, string>,
  payload?: unknown
): Promise<{ ok: true; item: PaymentGatedState | null } | { ok: false; message: string }> {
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
        message: mapPaymentGatedHttpError(response.status, extractPaymentErrorMessage(body)),
      };
    }
    return { ok: true, item: extractPaymentItem(body) };
  } catch {
    return { ok: false, message: "Network error while mutating payment-gated consultation record." };
  }
}

function PaymentGatedRecordList(props: {
  items: readonly PaymentGatedState[];
  mutating: boolean;
  onUpdate: (item: PaymentGatedState) => void;
  onDelete: (id: string) => void;
}): ReactElement {
  const { items, mutating, onUpdate, onDelete } = props;
  return (
    <ul aria-live="polite" className="alcalen-record-list">
      {items.map((item) => (
        <li className="alcalen-record-item" key={item.id}>
          <div>
            <strong>{item.payloadJson.consultation.bookingId}</strong> — <span>{item.status}</span> (v
            {item.version}, Risk: {item.riskScore.toFixed(1)}/100, Hold:{" "}
            {formatMoney(item.holdAmountCents, item.currency)})
          </div>
          <div className="alcalen-record-actions">
            <button disabled={mutating} onClick={() => onUpdate(item)} type="button">
              Update Hold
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

function usePaymentGatedConsultationPanelController(props: PaymentGatedConsultationPanelProps) {
  const { authToken = "", apiBaseUrl = "", initialStates = [], autoFetch = true } = props;
  const endpointUrl = `${apiBaseUrl}${PAYMENT_GATED_ENDPOINT}`;

  const [uiState, setUiState] = useState<PaymentGatedPanelUiState>(() => ({
    loading: false,
    mutating: false,
    errorMessage: null,
    degradedActive: hasDegradedPaymentState(initialStates),
    items: [...initialStates],
  }));
  const [bookingId, setBookingId] = useState<string>("bkg-consult-101");
  const [attendeeId, setAttendeeId] = useState<string>("att-enterprise-01");
  const [feeCents, setFeeCents] = useState<string>("15000");

  const fetchAssessments = useCallback(async (): Promise<void> => {
    setUiState((prev) => reducePaymentGatedState(prev, { type: "FETCH_START" }));
    const result = await requestPaymentList(endpointUrl, authToken);
    if (!result.ok) {
      setUiState((prev) => reducePaymentGatedState(prev, { type: "FETCH_ERROR", message: result.message }));
      return;
    }
    setUiState((prev) => reducePaymentGatedState(prev, { type: "FETCH_SUCCESS", items: result.items }));
  }, [authToken, endpointUrl]);

  useEffect(() => {
    if (autoFetch) {
      void fetchAssessments();
    }
  }, [autoFetch, fetchAssessments]);

  const handleCreate = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const idempotencyKey = createPaymentIdempotencyKey();
    setUiState((prev) => reducePaymentGatedState(prev, { type: "MUTATION_START" }));
    const payload = createPaymentGatedPayload(
      bookingId,
      attendeeId,
      parseFeeCents(feeCents),
      "USD",
      idempotencyKey
    );
    const result = await requestPaymentMutation(
      endpointUrl,
      "POST",
      buildPaymentGatedHeaders(authToken, idempotencyKey),
      payload
    );
    if (!result.ok) {
      setUiState((prev) =>
        reducePaymentGatedState(prev, { type: "MUTATION_ERROR", message: result.message })
      );
      return;
    }
    const savedItem = result.item;
    if (savedItem) {
      setUiState((prev) => reducePaymentGatedState(prev, { type: "UPSERT_ITEM", item: savedItem }));
      return;
    }
    await fetchAssessments();
  };

  const handleUpdate = async (item: PaymentGatedState): Promise<void> => {
    setUiState((prev) => reducePaymentGatedState(prev, { type: "MUTATION_START" }));
    const result = await requestPaymentMutation(endpointUrl, "PATCH", buildPaymentGatedHeaders(authToken), {
      id: item.id,
      expectedVersion: item.version,
      action: getNextHoldAction(item.status),
      reason: "Operator hold transition from Alcalen Batch 1 console",
    });
    if (!result.ok) {
      setUiState((prev) =>
        reducePaymentGatedState(prev, { type: "MUTATION_ERROR", message: result.message })
      );
      return;
    }
    const savedItem = result.item;
    if (savedItem) {
      setUiState((prev) => reducePaymentGatedState(prev, { type: "UPSERT_ITEM", item: savedItem }));
      return;
    }
    await fetchAssessments();
  };

  const handleDelete = async (id: string): Promise<void> => {
    setUiState((prev) => reducePaymentGatedState(prev, { type: "MUTATION_START" }));
    const deleteUrl = `${endpointUrl}?id=${encodeURIComponent(id)}`;
    const result = await requestPaymentMutation(deleteUrl, "DELETE", buildPaymentGatedHeaders(authToken));
    if (!result.ok) {
      setUiState((prev) =>
        reducePaymentGatedState(prev, { type: "MUTATION_ERROR", message: result.message })
      );
      return;
    }
    setUiState((prev) => reducePaymentGatedState(prev, { type: "REMOVE_ITEM", id }));
  };

  return {
    uiState,
    bookingId,
    setBookingId,
    attendeeId,
    setAttendeeId,
    feeCents,
    setFeeCents,
    fetchAssessments,
    handleCreate,
    handleUpdate,
    handleDelete,
  };
}

function PaymentGatedConsultationPanel(props: PaymentGatedConsultationPanelProps): ReactElement {
  const {
    uiState,
    bookingId,
    setBookingId,
    attendeeId,
    setAttendeeId,
    feeCents,
    setFeeCents,
    fetchAssessments,
    handleCreate,
    handleUpdate,
    handleDelete,
  } = usePaymentGatedConsultationPanelController(props);
  return (
    <section
      aria-busy={uiState.loading || uiState.mutating}
      aria-label="Payment-Gated Consultation and No-Show Risk Panel"
      className="alcalen-panel"
      role="region">
      <AlcalenPanelChrome
        degradedActive={uiState.degradedActive}
        degradedMessage="Deterministic local hold-policy evaluation is active while payment risk model recovers."
        errorMessage={uiState.errorMessage}
        loading={uiState.loading}
        mutating={uiState.mutating}
        onRefresh={() => void fetchAssessments()}
        retryLabel="Retry payment sync"
        title="Payment-Gated Consultations & No-Show (R18-F04)"
      />
      <form className="alcalen-crud-form" onSubmit={(event) => void handleCreate(event)}>
        <label htmlFor="pgc-booking-id">Booking ID</label>
        <input
          id="pgc-booking-id"
          onChange={(event) => setBookingId(event.target.value)}
          required
          type="text"
          value={bookingId}
        />
        <label htmlFor="pgc-attendee-id">Attendee ID</label>
        <input
          id="pgc-attendee-id"
          onChange={(event) => setAttendeeId(event.target.value)}
          required
          type="text"
          value={attendeeId}
        />
        <label htmlFor="pgc-fee-cents">Fee (cents)</label>
        <input
          id="pgc-fee-cents"
          min={0}
          onChange={(event) => setFeeCents(event.target.value)}
          required
          type="number"
          value={feeCents}
        />
        <button disabled={uiState.mutating} type="submit">
          Assess Consultation
        </button>
      </form>
      {uiState.loading && <p role="status">Evaluating no-show risk and payment hold requirements...</p>}
      {!uiState.loading && uiState.items.length === 0 && (
        <p aria-live="polite">No payment-gated consultation assessments are active for this tenant.</p>
      )}
      {!uiState.loading && uiState.items.length > 0 && (
        <PaymentGatedRecordList
          items={uiState.items}
          mutating={uiState.mutating}
          onDelete={(id) => void handleDelete(id)}
          onUpdate={(item) => void handleUpdate(item)}
        />
      )}
    </section>
  );
}

function PaymentGatedConsultationPanelWorkspace(scope: TeamScope) {
  return (
    <BookingWorkspace
      scope={scope}
      spec={{
        slug: "payment-gated",
        title: "Consultation quotes",
        description:
          "Verify a team booking against its Stripe payment intent and calculate the no-show fee. Saving a quote never charges a card.",
        submit: "Verify quote",
        fields: (
          <>
            <InputField label="Booking UID" name="bookingUid" minLength={3} maxLength={128} />
            <InputField
              label="Stripe payment intent ID"
              name="intent"
              autoComplete="off"
              pattern="pi_[a-zA-Z0-9_]{4,120}"
            />
            <InputField label="Amount in minor units" name="amount" type="number" min={100} max={99999999} />
            <label>
              Currency
              <select required name="currency" className="block w-full">
                {["USD", "EUR", "GBP", "INR"].map((code) => (
                  <option key={code} value={code}>
                    {code}
                  </option>
                ))}
              </select>
            </label>
            <InputField label="No-show fee percentage" name="percent" type="number" min={0} max={100} />
          </>
        ),
        payload(form) {
          return {
            bookingUid: field(form, "bookingUid"),
            stripePaymentIntentId: field(form, "intent"),
            amountCents: Number(field(form, "amount")),
            currency: field(form, "currency"),
            noShowFeePercent: Number(field(form, "percent")),
          };
        },
        summary: (data) =>
          String(data.bookingUid) +
          " · " +
          String(data.currency) +
          " " +
          (Number(data.noShowFeeCents) / 100).toFixed(2) +
          " no-show fee",
        removeLabel: "Remove quote",
      }}
    />
  );
}
export {
  PAYMENT_GATED_ENDPOINT,
  PaymentGatedConsultationPanel,
  buildPaymentGatedHeaders,
  createPaymentGatedPayload,
  mapPaymentGatedHttpError,
  reducePaymentGatedState,
};
export type { PaymentGatedConsultationPanelProps, PaymentGatedPanelAction, PaymentGatedPanelUiState };

export { PaymentGatedConsultationPanelWorkspace };
