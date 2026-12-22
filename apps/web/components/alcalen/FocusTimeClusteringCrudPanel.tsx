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

const FOCUS_TIME_CLUSTERING_ENDPOINT = BATCH12_ENDPOINTS.f58;

interface FocusTimeClusteringCrudPanelProps {
  auth: Batch12AuthConfig;
}

interface FocusTimeClusteringDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  minFocusBlockMinutes: string;
  clusterStrategy: string;
  protectMornings: boolean;
}

const EMPTY_DRAFT: FocusTimeClusteringDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  minFocusBlockMinutes: "120",
  clusterStrategy: "back_to_back",
  protectMornings: true,
};

function draftFromRecord(record: Batch12CrudRecord): FocusTimeClusteringDraft {
  let minFocusBlockMinutes = EMPTY_DRAFT.minFocusBlockMinutes;
  if (
    typeof record.config.minFocusBlockMinutes === "number" ||
    typeof record.config.minFocusBlockMinutes === "string"
  ) {
    minFocusBlockMinutes = String(record.config.minFocusBlockMinutes);
  }
  const clusterStrategy =
    typeof record.config.clusterStrategy === "string"
      ? record.config.clusterStrategy
      : EMPTY_DRAFT.clusterStrategy;
  const protectMornings =
    typeof record.config.protectMornings === "boolean"
      ? record.config.protectMornings
      : EMPTY_DRAFT.protectMornings;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    minFocusBlockMinutes,
    clusterStrategy,
    protectMornings,
  };
}

function buildFocusTimeClusteringConfig(draft: FocusTimeClusteringDraft): Record<string, unknown> {
  const parsedMinutes = Number(draft.minFocusBlockMinutes);
  const minFocusBlockMinutes = Number.isFinite(parsedMinutes) && parsedMinutes > 0 ? parsedMinutes : 120;
  return {
    minFocusBlockMinutes,
    clusterStrategy: draft.clusterStrategy.trim() || "back_to_back",
    protectMornings: draft.protectMornings,
  };
}

function useFocusTimeClusteringCrud(auth: Batch12AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch12CrudState, INITIAL_BATCH12_CRUD_STATE);
  const [draft, setDraft] = useState<FocusTimeClusteringDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch12CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f58");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to load focus-time clustering policies.";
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
      const config = buildFocusTimeClusteringConfig(draft);
      try {
        let record: Batch12CrudRecord;
        if (draft.id) {
          record = await client.update("f58", {
            id: draft.id,
            name: draft.name.trim(),
            status: draft.status,
            config,
            expectedVersion: draft.expectedVersion ?? undefined,
          });
        } else {
          record = await client.create("f58", {
            name: draft.name.trim(),
            status: draft.status,
            config,
          });
        }
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to save focus-time clustering policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch12CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f58", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to delete focus-time clustering policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface FocusTimeClusteringFormProps {
  draft: FocusTimeClusteringDraft;
  mutating: boolean;
  onChange: (next: FocusTimeClusteringDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function FocusTimeClusteringForm(props: FocusTimeClusteringFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  const submitLabel = draft.id ? "Update Clustering Policy" : "Create Clustering Policy";
  return (
    <form aria-label="Focus-Time Clustering Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Policy Name
        <input
          aria-label="Policy Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Engineering Deep-Work Shield"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Min Focus Block Minutes
        <input
          aria-label="Min Focus Block Minutes"
          onChange={(event) => onChange({ ...draft, minFocusBlockMinutes: event.target.value })}
          placeholder="120"
          type="text"
          value={draft.minFocusBlockMinutes}
        />
      </label>
      <label>
        Clustering Strategy
        <select
          aria-label="Clustering Strategy"
          onChange={(event) => onChange({ ...draft, clusterStrategy: event.target.value })}
          value={draft.clusterStrategy}>
          <option value="back_to_back">Back-to-Back</option>
          <option value="afternoon_batch">Afternoon Batch</option>
          <option value="single_day_pack">Single-Day Pack</option>
        </select>
      </label>
      <label>
        <input
          aria-label="Protect Mornings"
          checked={draft.protectMornings}
          onChange={(event) => onChange({ ...draft, protectMornings: event.target.checked })}
          type="checkbox"
        />
        Protect Mornings
      </label>
      <label>
        Status
        <select
          aria-label="Clustering Policy Status"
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

interface FocusTimeClusteringListProps {
  items: Batch12CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch12CrudRecord) => void;
  onDelete: (record: Batch12CrudRecord) => void;
}

function FocusTimeClusteringList(props: FocusTimeClusteringListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading focus-time clustering policies...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No focus-time clustering policies configured yet.</p>;
  }
  return (
    <ul aria-label="Focus-Time Clustering Policies" className="alcalen-record-list">
      {props.items.map((record) => {
        const morningLabel = record.config.protectMornings === false ? "Flexible" : "Protected";
        return (
          <li className="alcalen-record-row" key={record.id}>
            <div>
              <strong>{record.name}</strong>{" "}
              <span>
                ({record.status}, v{record.version})
              </span>
              <p>
                Min Block: {String(record.config.minFocusBlockMinutes ?? 120)}m | Strategy:{" "}
                {String(record.config.clusterStrategy ?? "back_to_back")} | Mornings: {morningLabel}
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

function FocusTimeClusteringCrudPanel(props: FocusTimeClusteringCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useFocusTimeClusteringCrud(
    props.auth
  );

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F58 Focus-Time Defense & Meeting Clustering"
      className="alcalen-crud-panel"
      data-endpoint={FOCUS_TIME_CLUSTERING_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F58: Focus-Time Defense & Meeting Clustering"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Focus-time clustering healthy
        </p>
      )}
      <FocusTimeClusteringForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <FocusTimeClusteringList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { FOCUS_TIME_CLUSTERING_ENDPOINT, FocusTimeClusteringCrudPanel };
export type { FocusTimeClusteringCrudPanelProps };
