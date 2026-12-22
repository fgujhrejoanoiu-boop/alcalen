"use client";

import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import type { Batch12AuthConfig, Batch12CrudRecord } from "./AlcalenBatch12CrudClient";
import {
  BATCH12_ENDPOINTS,
  createBatch12CrudClient,
  INITIAL_BATCH12_CRUD_STATE,
  reduceBatch12CrudState,
} from "./AlcalenBatch12CrudClient";
import { AlcalenPanelChrome } from "./AlcalenPanelChrome";

const RECURRING_PACKAGE_CREDIT_ENDPOINT = BATCH12_ENDPOINTS.f57;

interface RecurringPackageCreditCrudPanelProps {
  auth: Batch12AuthConfig;
}

interface RecurringPackageCreditDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  cadence: string;
  totalCredits: string;
  expirationDays: string;
}

const EMPTY_DRAFT: RecurringPackageCreditDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  cadence: "weekly",
  totalCredits: "10",
  expirationDays: "90",
};

function draftFromRecord(record: Batch12CrudRecord): RecurringPackageCreditDraft {
  const cadence = typeof record.config.cadence === "string" ? record.config.cadence : EMPTY_DRAFT.cadence;
  let totalCredits = EMPTY_DRAFT.totalCredits;
  if (typeof record.config.totalCredits === "number" || typeof record.config.totalCredits === "string") {
    totalCredits = String(record.config.totalCredits);
  }
  let expirationDays = EMPTY_DRAFT.expirationDays;
  if (typeof record.config.expirationDays === "number" || typeof record.config.expirationDays === "string") {
    expirationDays = String(record.config.expirationDays);
  }
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    cadence,
    totalCredits,
    expirationDays,
  };
}

function buildRecurringPackageCreditConfig(draft: RecurringPackageCreditDraft): Record<string, unknown> {
  const parsedCredits = Number(draft.totalCredits);
  const totalCredits = Number.isFinite(parsedCredits) && parsedCredits > 0 ? parsedCredits : 10;
  const parsedDays = Number(draft.expirationDays);
  const expirationDays = Number.isFinite(parsedDays) && parsedDays > 0 ? parsedDays : 90;
  return {
    cadence: draft.cadence.trim() || "weekly",
    totalCredits,
    expirationDays,
  };
}

function useRecurringPackageCreditCrud(auth: Batch12AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch12CrudState, INITIAL_BATCH12_CRUD_STATE);
  const [draft, setDraft] = useState<RecurringPackageCreditDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch12CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f57");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to load recurring package credit policies.";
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
      const config = buildRecurringPackageCreditConfig(draft);
      try {
        let record: Batch12CrudRecord;
        if (draft.id) {
          record = await client.update("f57", {
            id: draft.id,
            name: draft.name.trim(),
            status: draft.status,
            config,
            expectedVersion: draft.expectedVersion ?? undefined,
          });
        } else {
          record = await client.create("f57", {
            name: draft.name.trim(),
            status: draft.status,
            config,
          });
        }
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to save recurring package credit policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch12CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f57", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to delete recurring package credit policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface RecurringPackageCreditFormProps {
  draft: RecurringPackageCreditDraft;
  mutating: boolean;
  onChange: (next: RecurringPackageCreditDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function RecurringPackageCreditForm(props: RecurringPackageCreditFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  const submitLabel = draft.id ? "Update Package Policy" : "Create Package Policy";
  return (
    <form aria-label="Recurring Package Credit Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Package Name
        <input
          aria-label="Package Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="10-Session Executive Coaching Pack"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Recurrence Cadence
        <select
          aria-label="Recurrence Cadence"
          onChange={(event) => onChange({ ...draft, cadence: event.target.value })}
          value={draft.cadence}>
          <option value="weekly">Weekly</option>
          <option value="biweekly">Biweekly</option>
          <option value="monthly">Monthly</option>
          <option value="flexible">Flexible</option>
        </select>
      </label>
      <label>
        Total Credits
        <input
          aria-label="Total Credits"
          onChange={(event) => onChange({ ...draft, totalCredits: event.target.value })}
          placeholder="10"
          type="text"
          value={draft.totalCredits}
        />
      </label>
      <label>
        Expiration Days
        <input
          aria-label="Expiration Days"
          onChange={(event) => onChange({ ...draft, expirationDays: event.target.value })}
          placeholder="90"
          type="text"
          value={draft.expirationDays}
        />
      </label>
      <label>
        Status
        <select
          aria-label="Package Policy Status"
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

interface RecurringPackageCreditListProps {
  items: Batch12CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch12CrudRecord) => void;
  onDelete: (record: Batch12CrudRecord) => void;
}

function RecurringPackageCreditList(props: RecurringPackageCreditListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading recurring package credit policies...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No recurring package credit policies configured yet.</p>;
  }
  return (
    <ul aria-label="Recurring Package Credit Policies" className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong>{" "}
            <span>
              ({record.status}, v{record.version})
            </span>
            <p>
              Cadence: {String(record.config.cadence ?? "weekly")} | Credits:{" "}
              {String(record.config.totalCredits ?? 10)} | Expires:{" "}
              {String(record.config.expirationDays ?? 90)}d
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

function RecurringPackageCreditCrudPanel(props: RecurringPackageCreditCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useRecurringPackageCreditCrud(
    props.auth
  );

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F57 Recurring Series & Package Credits"
      className="alcalen-crud-panel"
      data-endpoint={RECURRING_PACKAGE_CREDIT_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F57: Recurring Series & Package Credits"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Recurring package credits healthy
        </p>
      )}
      <RecurringPackageCreditForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <RecurringPackageCreditList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { RECURRING_PACKAGE_CREDIT_ENDPOINT, RecurringPackageCreditCrudPanel };
export type { RecurringPackageCreditCrudPanelProps };
