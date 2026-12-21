"use client";

import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import type { Batch15AuthConfig, Batch15CrudRecord } from "./AlcalenBatch15CrudClient";
import {
  BATCH15_ENDPOINTS,
  createBatch15CrudClient,
  INITIAL_BATCH15_CRUD_STATE,
  reduceBatch15CrudState,
} from "./AlcalenBatch15CrudClient";
import { AlcalenPanelChrome } from "./AlcalenPanelChrome";

const ACTIVE_USER_FAIR_BILLING_ENDPOINT = BATCH15_ENDPOINTS.f74;

interface ActiveUserFairBillingCrudPanelProps {
  auth: Batch15AuthConfig;
}

interface ActiveUserFairBillingDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  billingCadence: string;
  inactivityThresholdDays: number;
  autoProrateInactive: boolean;
}

const EMPTY_DRAFT: ActiveUserFairBillingDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  billingCadence: "monthly",
  inactivityThresholdDays: 30,
  autoProrateInactive: true,
};

function draftFromRecord(record: Batch15CrudRecord): ActiveUserFairBillingDraft {
  const billingCadence =
    typeof record.config.billingCadence === "string"
      ? record.config.billingCadence
      : EMPTY_DRAFT.billingCadence;
  const inactivityThresholdDays =
    typeof record.config.inactivityThresholdDays === "number" &&
    Number.isFinite(record.config.inactivityThresholdDays)
      ? record.config.inactivityThresholdDays
      : EMPTY_DRAFT.inactivityThresholdDays;
  const autoProrateInactive =
    typeof record.config.autoProrateInactive === "boolean"
      ? record.config.autoProrateInactive
      : EMPTY_DRAFT.autoProrateInactive;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    billingCadence,
    inactivityThresholdDays,
    autoProrateInactive,
  };
}

function buildActiveUserFairBillingConfig(draft: ActiveUserFairBillingDraft): Record<string, unknown> {
  return {
    billingCadence: draft.billingCadence.trim() || "monthly",
    inactivityThresholdDays: Math.max(1, Math.round(draft.inactivityThresholdDays)),
    autoProrateInactive: draft.autoProrateInactive,
  };
}

function useActiveUserFairBillingCrud(auth: Batch15AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch15CrudState, INITIAL_BATCH15_CRUD_STATE);
  const [draft, setDraft] = useState<ActiveUserFairBillingDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch15CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f74");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to load active user fair billing meters.";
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
      const config = buildActiveUserFairBillingConfig(draft);
      try {
        let record: Batch15CrudRecord;
        if (draft.id) {
          record = await client.update("f74", {
            id: draft.id,
            name: draft.name.trim(),
            status: draft.status,
            config,
            expectedVersion: draft.expectedVersion ?? undefined,
          });
        } else {
          record = await client.create("f74", {
            name: draft.name.trim(),
            status: draft.status,
            config,
          });
        }
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to save active user fair billing meter.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch15CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f74", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to delete active user fair billing meter.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface ActiveUserFairBillingFormProps {
  draft: ActiveUserFairBillingDraft;
  mutating: boolean;
  onChange: (next: ActiveUserFairBillingDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function ActiveUserFairBillingForm(props: ActiveUserFairBillingFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  const submitLabel = draft.id ? "Update Billing Meter" : "Create Billing Meter";
  return (
    <form aria-label="Active User Fair Billing Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Meter Name
        <input
          aria-label="Billing Meter Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Enterprise Seat Activity Meter"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Billing Cadence
        <select
          aria-label="Billing Cadence"
          onChange={(event) => onChange({ ...draft, billingCadence: event.target.value })}
          value={draft.billingCadence}>
          <option value="monthly">Monthly</option>
          <option value="quarterly">Quarterly</option>
          <option value="annual">Annual</option>
        </select>
      </label>
      <label>
        Inactivity Threshold Days
        <input
          aria-label="Inactivity Threshold Days"
          min={1}
          onChange={(event) =>
            onChange({ ...draft, inactivityThresholdDays: Number(event.target.value) || 1 })
          }
          type="number"
          value={draft.inactivityThresholdDays}
        />
      </label>
      <label>
        <input
          aria-label="Auto Prorate Inactive"
          checked={draft.autoProrateInactive}
          onChange={(event) => onChange({ ...draft, autoProrateInactive: event.target.checked })}
          type="checkbox"
        />
        Auto Prorate Inactive
      </label>
      <label>
        Status
        <select
          aria-label="Fair Billing Status"
          onChange={(event) => onChange({ ...draft, status: event.target.value })}
          value={draft.status}>
          <option value="active">Active</option>
          <option value="paused">Paused</option>
          <option value="draft">Draft</option>
        </select>
      </label>
      <div className="alcalen-form-actions">
        <button disabled={mutating} type="submit">
          {submitLabel}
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

interface ActiveUserFairBillingListProps {
  items: Batch15CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch15CrudRecord) => void;
  onDelete: (record: Batch15CrudRecord) => void;
}

function ActiveUserFairBillingList(props: ActiveUserFairBillingListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading active user fair billing meters...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No active user fair billing meters configured yet.</p>;
  }
  return (
    <ul aria-label="Active User Fair Billing Meters" className="alcalen-record-list">
      {props.items.map((record) => {
        const prorateLabel = record.config.autoProrateInactive === false ? "Disabled" : "Enabled";
        return (
          <li className="alcalen-record-row" key={record.id}>
            <div>
              <strong>{record.name}</strong>{" "}
              <span>
                ({record.status}, v{record.version})
              </span>
              <p>
                Cadence: {String(record.config.billingCadence ?? "monthly")} | Threshold:{" "}
                {String(record.config.inactivityThresholdDays ?? 30)}d | Auto-Prorate: {prorateLabel}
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
        );
      })}
    </ul>
  );
}

function ActiveUserFairBillingCrudPanel(props: ActiveUserFairBillingCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useActiveUserFairBillingCrud(
    props.auth
  );

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R19-F74 Active User Fair Billing"
      className="alcalen-crud-panel"
      data-endpoint={ACTIVE_USER_FAIR_BILLING_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R19-F74: Active User Fair Billing"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Active user fair billing healthy
        </p>
      )}
      <ActiveUserFairBillingForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <ActiveUserFairBillingList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { ACTIVE_USER_FAIR_BILLING_ENDPOINT, ActiveUserFairBillingCrudPanel };
export type { ActiveUserFairBillingCrudPanelProps };
