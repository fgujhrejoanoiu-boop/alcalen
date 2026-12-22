"use client";

import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import type { Batch10AuthConfig, Batch10CrudRecord } from "./AlcalenBatch10CrudClient";
import {
  BATCH10_ENDPOINTS,
  createBatch10CrudClient,
  INITIAL_BATCH10_CRUD_STATE,
  reduceBatch10CrudState,
} from "./AlcalenBatch10CrudClient";
import { AlcalenPanelChrome } from "./AlcalenPanelChrome";

const NO_SHOW_CARD_HOLD_ENDPOINT = BATCH10_ENDPOINTS.f48;

interface NoShowCardHoldCrudPanelProps {
  auth: Batch10AuthConfig;
}

interface NoShowCardHoldDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  holdAmountCents: string;
  currency: string;
  cancellationWindowHours: string;
}

const EMPTY_DRAFT: NoShowCardHoldDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  holdAmountCents: "5000",
  currency: "USD",
  cancellationWindowHours: "24",
};

function draftFromRecord(record: Batch10CrudRecord): NoShowCardHoldDraft {
  const holdAmountCents =
    typeof record.config.holdAmountCents === "number" || typeof record.config.holdAmountCents === "string"
      ? String(record.config.holdAmountCents)
      : EMPTY_DRAFT.holdAmountCents;
  const currency = typeof record.config.currency === "string" ? record.config.currency : EMPTY_DRAFT.currency;
  const cancellationWindowHours =
    typeof record.config.cancellationWindowHours === "number" ||
    typeof record.config.cancellationWindowHours === "string"
      ? String(record.config.cancellationWindowHours)
      : EMPTY_DRAFT.cancellationWindowHours;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    holdAmountCents,
    currency,
    cancellationWindowHours,
  };
}

function buildNoShowCardHoldConfig(draft: NoShowCardHoldDraft): Record<string, unknown> {
  const parsedAmount = Number(draft.holdAmountCents);
  const parsedWindow = Number(draft.cancellationWindowHours);
  const holdAmountCents = Number.isFinite(parsedAmount) && parsedAmount > 0 ? parsedAmount : 5000;
  const cancellationWindowHours = Number.isFinite(parsedWindow) && parsedWindow >= 0 ? parsedWindow : 24;
  return {
    holdAmountCents,
    currency: draft.currency.trim().toUpperCase() || "USD",
    cancellationWindowHours,
  };
}

function useNoShowCardHoldCrud(auth: Batch10AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch10CrudState, INITIAL_BATCH10_CRUD_STATE);
  const [draft, setDraft] = useState<NoShowCardHoldDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch10CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f48");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load no-show card hold policies.";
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
      const config = buildNoShowCardHoldConfig(draft);
      try {
        const record = draft.id
          ? await client.update("f48", {
              id: draft.id,
              name: draft.name.trim(),
              status: draft.status,
              config,
              expectedVersion: draft.expectedVersion ?? undefined,
            })
          : await client.create("f48", { name: draft.name.trim(), status: draft.status, config });
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to save no-show card hold policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch10CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f48", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to delete no-show card hold policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface NoShowCardHoldFormProps {
  draft: NoShowCardHoldDraft;
  mutating: boolean;
  onChange: (next: NoShowCardHoldDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function NoShowCardHoldForm(props: NoShowCardHoldFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  return (
    <form aria-label="No-Show Card Hold Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Policy Name
        <input
          aria-label="Policy Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="VIP Consultation Card Hold"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Hold Amount (Cents)
        <input
          aria-label="Hold Amount Cents"
          onChange={(event) => onChange({ ...draft, holdAmountCents: event.target.value })}
          placeholder="5000"
          type="text"
          value={draft.holdAmountCents}
        />
      </label>
      <label>
        Currency
        <select
          aria-label="Currency"
          onChange={(event) => onChange({ ...draft, currency: event.target.value })}
          value={draft.currency}>
          <option value="USD">USD</option>
          <option value="EUR">EUR</option>
          <option value="GBP">GBP</option>
          <option value="INR">INR</option>
        </select>
      </label>
      <label>
        Cancellation Window (Hours)
        <input
          aria-label="Cancellation Window Hours"
          onChange={(event) => onChange({ ...draft, cancellationWindowHours: event.target.value })}
          placeholder="24"
          type="text"
          value={draft.cancellationWindowHours}
        />
      </label>
      <label>
        Status
        <select
          aria-label="Policy Status"
          onChange={(event) => onChange({ ...draft, status: event.target.value })}
          value={draft.status}>
          <option value="active">Active</option>
          <option value="paused">Paused</option>
          <option value="draft">Draft</option>
        </select>
      </label>
      <div className="alcalen-form-actions">
        <button disabled={mutating} type="submit">
          {draft.id ? "Update Policy" : "Create Policy"}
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

interface NoShowCardHoldListProps {
  items: Batch10CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch10CrudRecord) => void;
  onDelete: (record: Batch10CrudRecord) => void;
}

function NoShowCardHoldList(props: NoShowCardHoldListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading no-show card hold policies...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No no-show card hold policies configured yet.</p>;
  }
  return (
    <ul aria-label="No-Show Card Hold Policies" className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong>{" "}
            <span>
              ({record.status}, v{record.version})
            </span>
            <p>
              Hold: {String(record.config.holdAmountCents ?? 5000)} {String(record.config.currency ?? "USD")}{" "}
              cents | Window: {String(record.config.cancellationWindowHours ?? 24)}h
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

function NoShowCardHoldCrudPanel(props: NoShowCardHoldCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useNoShowCardHoldCrud(
    props.auth
  );

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F48 No-Show Card Hold & Auto-Fee Engine"
      className="alcalen-crud-panel"
      data-endpoint={NO_SHOW_CARD_HOLD_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F48: No-Show Card Hold & Auto-Fee Engine"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          No-show card hold engine healthy
        </p>
      )}
      <NoShowCardHoldForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <NoShowCardHoldList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { NO_SHOW_CARD_HOLD_ENDPOINT, NoShowCardHoldCrudPanel };
export type { NoShowCardHoldCrudPanelProps };
