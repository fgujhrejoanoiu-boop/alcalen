"use client";

import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import type { Batch9AuthConfig, Batch9CrudRecord } from "./AlcalenBatch9CrudClient";
import {
  BATCH9_ENDPOINTS,
  createBatch9CrudClient,
  INITIAL_BATCH9_CRUD_STATE,
  reduceBatch9CrudState,
} from "./AlcalenBatch9CrudClient";
import { AlcalenPanelChrome } from "./AlcalenPanelChrome";

const WEIGHTED_ROUND_ROBIN_ENDPOINT = BATCH9_ENDPOINTS.f43;

interface WeightedRoundRobinCrudPanelProps {
  auth: Batch9AuthConfig;
}

interface WeightedRoundRobinDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  distributionMode: string;
  defaultWeight: string;
  maxDailyCap: string;
}

const EMPTY_DRAFT: WeightedRoundRobinDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  distributionMode: "strict-weight",
  defaultWeight: "10",
  maxDailyCap: "12",
};

function draftFromRecord(record: Batch9CrudRecord): WeightedRoundRobinDraft {
  const distributionMode =
    typeof record.config.distributionMode === "string"
      ? record.config.distributionMode
      : EMPTY_DRAFT.distributionMode;
  const defaultWeight =
    typeof record.config.defaultWeight === "number" || typeof record.config.defaultWeight === "string"
      ? String(record.config.defaultWeight)
      : EMPTY_DRAFT.defaultWeight;
  const maxDailyCap =
    typeof record.config.maxDailyCap === "number" || typeof record.config.maxDailyCap === "string"
      ? String(record.config.maxDailyCap)
      : EMPTY_DRAFT.maxDailyCap;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    distributionMode,
    defaultWeight,
    maxDailyCap,
  };
}

function buildWeightedRoundRobinConfig(draft: WeightedRoundRobinDraft): Record<string, unknown> {
  const parsedWeight = Number(draft.defaultWeight);
  const parsedCap = Number(draft.maxDailyCap);
  const defaultWeight = Number.isFinite(parsedWeight) && parsedWeight > 0 ? parsedWeight : 10;
  const maxDailyCap = Number.isFinite(parsedCap) && parsedCap > 0 ? parsedCap : 12;
  return {
    distributionMode: draft.distributionMode.trim() || "strict-weight",
    defaultWeight,
    maxDailyCap,
  };
}

function useWeightedRoundRobinCrud(auth: Batch9AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch9CrudState, INITIAL_BATCH9_CRUD_STATE);
  const [draft, setDraft] = useState<WeightedRoundRobinDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch9CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f43");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load weighted round-robin pools.";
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
      const config = buildWeightedRoundRobinConfig(draft);
      try {
        const record = draft.id
          ? await client.update("f43", {
              id: draft.id,
              name: draft.name.trim(),
              status: draft.status,
              config,
              expectedVersion: draft.expectedVersion ?? undefined,
            })
          : await client.create("f43", { name: draft.name.trim(), status: draft.status, config });
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to save weighted round-robin pool.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch9CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f43", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to delete weighted round-robin pool.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface WeightedRoundRobinFormProps {
  draft: WeightedRoundRobinDraft;
  mutating: boolean;
  onChange: (next: WeightedRoundRobinDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function WeightedRoundRobinForm(props: WeightedRoundRobinFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  return (
    <form aria-label="Weighted Round-Robin Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Pool Name
        <input
          aria-label="Pool Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="EMEA Senior AE Pool"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Distribution Mode
        <select
          aria-label="Distribution Mode"
          onChange={(event) => onChange({ ...draft, distributionMode: event.target.value })}
          value={draft.distributionMode}>
          <option value="strict-weight">Strict Weight</option>
          <option value="availability-first">Availability First</option>
          <option value="deficit-balanced">Deficit Balanced</option>
        </select>
      </label>
      <label>
        Default Weight
        <input
          aria-label="Default Weight"
          onChange={(event) => onChange({ ...draft, defaultWeight: event.target.value })}
          placeholder="10"
          type="text"
          value={draft.defaultWeight}
        />
      </label>
      <label>
        Max Daily Cap
        <input
          aria-label="Max Daily Cap"
          onChange={(event) => onChange({ ...draft, maxDailyCap: event.target.value })}
          placeholder="12"
          type="text"
          value={draft.maxDailyCap}
        />
      </label>
      <label>
        Status
        <select
          aria-label="Pool Status"
          onChange={(event) => onChange({ ...draft, status: event.target.value })}
          value={draft.status}>
          <option value="active">Active</option>
          <option value="paused">Paused</option>
          <option value="draft">Draft</option>
        </select>
      </label>
      <div className="alcalen-form-actions">
        <button disabled={mutating} type="submit">
          {draft.id ? "Update Pool" : "Create Pool"}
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

interface WeightedRoundRobinListProps {
  items: Batch9CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch9CrudRecord) => void;
  onDelete: (record: Batch9CrudRecord) => void;
}

function WeightedRoundRobinList(props: WeightedRoundRobinListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading weighted round-robin pools...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No weighted round-robin pools configured yet.</p>;
  }
  return (
    <ul aria-label="Weighted Round-Robin Pools" className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong>{" "}
            <span>
              ({record.status}, v{record.version})
            </span>
            <p>
              Mode: {String(record.config.distributionMode ?? "strict-weight")} | Weight:{" "}
              {String(record.config.defaultWeight ?? 10)} | Cap: {String(record.config.maxDailyCap ?? 12)}/day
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

function WeightedRoundRobinCrudPanel(props: WeightedRoundRobinCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useWeightedRoundRobinCrud(
    props.auth
  );

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F43 Weighted Round-Robin"
      className="alcalen-crud-panel"
      data-endpoint={WEIGHTED_ROUND_ROBIN_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F43: Weighted Round-Robin"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Weighted round-robin allocator healthy
        </p>
      )}
      <WeightedRoundRobinForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <WeightedRoundRobinList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { WEIGHTED_ROUND_ROBIN_ENDPOINT, WeightedRoundRobinCrudPanel };
export type { WeightedRoundRobinCrudPanelProps };
