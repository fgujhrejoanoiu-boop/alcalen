"use client";

import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import type { Batch4AuthConfig, Batch4CrudRecord } from "./AlcalenBatch4CrudClient";
import {
  BATCH4_ENDPOINTS,
  createBatch4CrudClient,
  INITIAL_BATCH4_CRUD_STATE,
  reduceBatch4CrudState,
} from "./AlcalenBatch4CrudClient";
import { AlcalenPanelChrome } from "./AlcalenPanelChrome";

const BILLING_METERING_ENDPOINT = BATCH4_ENDPOINTS.f20;

interface BillingMeteringCrudPanelProps {
  auth: Batch4AuthConfig;
}

interface BillingMeteringDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  stripePriceId: string;
  meterEventName: string;
  monthlyQuota: string;
}

const EMPTY_DRAFT: BillingMeteringDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  stripePriceId: "price_usage_pro",
  meterEventName: "bookings.confirmed",
  monthlyQuota: "10000",
};

function draftFromRecord(record: Batch4CrudRecord): BillingMeteringDraft {
  const stripePriceId =
    typeof record.config.stripePriceId === "string" ? record.config.stripePriceId : EMPTY_DRAFT.stripePriceId;
  const meterEventName =
    typeof record.config.meterEventName === "string"
      ? record.config.meterEventName
      : EMPTY_DRAFT.meterEventName;
  const monthlyQuota =
    typeof record.config.monthlyQuota === "number"
      ? String(record.config.monthlyQuota)
      : EMPTY_DRAFT.monthlyQuota;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    stripePriceId,
    meterEventName,
    monthlyQuota,
  };
}

function buildBillingConfig(draft: BillingMeteringDraft): Record<string, unknown> {
  return {
    stripePriceId: draft.stripePriceId.trim() || EMPTY_DRAFT.stripePriceId,
    meterEventName: draft.meterEventName.trim() || EMPTY_DRAFT.meterEventName,
    monthlyQuota: Number(draft.monthlyQuota) || 10000,
  };
}

function useBillingMeteringCrud(auth: Batch4AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch4CrudState, INITIAL_BATCH4_CRUD_STATE);
  const [draft, setDraft] = useState<BillingMeteringDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch4CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f20");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load billing metering plans.";
      dispatch({ type: "LOAD_ERROR", message });
    }
  }, [client]);

  useEffect(() => {
    void loadRecords();
  }, [loadRecords]);

  const handleSubmit = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (draft.name.trim().length === 0) {
        return;
      }
      dispatch({ type: "MUTATE_START" });
      const config = buildBillingConfig(draft);
      try {
        const record = draft.id
          ? await client.update("f20", {
              id: draft.id,
              name: draft.name.trim(),
              status: draft.status,
              config,
              expectedVersion: draft.expectedVersion ?? undefined,
            })
          : await client.create("f20", { name: draft.name.trim(), status: draft.status, config });
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to save billing metering plan.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch4CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f20", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to delete billing metering plan.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface BillingMeteringFormProps {
  draft: BillingMeteringDraft;
  mutating: boolean;
  onChange: (next: BillingMeteringDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function BillingMeteringForm(props: BillingMeteringFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  return (
    <form aria-label="Billing Metering Plan Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Plan Name
        <input
          aria-label="Plan Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Pro Usage-Based Booking Tier"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Stripe Price ID
        <input
          aria-label="Stripe Price ID"
          onChange={(event) => onChange({ ...draft, stripePriceId: event.target.value })}
          placeholder="price_usage_pro"
          type="text"
          value={draft.stripePriceId}
        />
      </label>
      <label>
        Meter Event Name
        <input
          aria-label="Meter Event Name"
          onChange={(event) => onChange({ ...draft, meterEventName: event.target.value })}
          placeholder="bookings.confirmed"
          type="text"
          value={draft.meterEventName}
        />
      </label>
      <label>
        Monthly Included Quota
        <input
          aria-label="Monthly Included Quota"
          min="1"
          onChange={(event) => onChange({ ...draft, monthlyQuota: event.target.value })}
          step="100"
          type="number"
          value={draft.monthlyQuota}
        />
      </label>
      <label>
        Status
        <select
          aria-label="Billing Plan Status"
          onChange={(event) => onChange({ ...draft, status: event.target.value })}
          value={draft.status}>
          <option value="active">Active</option>
          <option value="paused">Paused</option>
          <option value="draft">Draft</option>
        </select>
      </label>
      <div className="alcalen-form-actions">
        <button disabled={mutating} type="submit">
          {draft.id ? "Update Billing Plan" : "Create Billing Plan"}
        </button>
        {draft.id && (
          <button disabled={mutating} onClick={onCancel} type="button">
            Cancel Edit
          </button>
        )}
      </div>
    </form>
  );
}

interface BillingMeteringListProps {
  items: Batch4CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch4CrudRecord) => void;
  onDelete: (record: Batch4CrudRecord) => void;
}

function BillingMeteringList(props: BillingMeteringListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading billing metering plans...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No billing metering plans configured yet.</p>;
  }
  return (
    <ul aria-label="Billing Metering Plans" className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong>{" "}
            <span>
              ({record.status}, v{record.version})
            </span>
            <p>
              Price: {String(record.config.stripePriceId ?? "price_usage_pro")} | Meter:{" "}
              {String(record.config.meterEventName ?? "bookings.confirmed")} | Quota:{" "}
              {String(record.config.monthlyQuota ?? 10000)}/mo
            </p>
          </div>
          <div className="alcalen-row-actions">
            <button
              aria-label={`Edit ${record.name}`}
              disabled={props.mutating}
              onClick={() => props.onEdit(record)}
              type="button">
              Edit
            </button>
            <button
              aria-label={`Delete ${record.name}`}
              disabled={props.mutating}
              onClick={() => props.onDelete(record)}
              type="button">
              Delete
            </button>
          </div>
        </li>
      ))}
    </ul>
  );
}

function BillingMeteringCrudPanel(props: BillingMeteringCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useBillingMeteringCrud(
    props.auth
  );

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F20 Stripe Usage Metering and Self-Serve Billing"
      className="alcalen-crud-panel"
      data-endpoint={BILLING_METERING_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F20: Stripe Usage Metering & Self-Serve Billing"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Billing usage meter healthy
        </p>
      )}
      <BillingMeteringForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <BillingMeteringList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { BILLING_METERING_ENDPOINT, BillingMeteringCrudPanel };
export type { BillingMeteringCrudPanelProps };
