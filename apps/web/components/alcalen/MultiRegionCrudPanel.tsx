"use client";

import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import type { Batch8AuthConfig, Batch8CrudRecord } from "./AlcalenBatch8CrudClient";
import {
  BATCH8_ENDPOINTS,
  createBatch8CrudClient,
  INITIAL_BATCH8_CRUD_STATE,
  reduceBatch8CrudState,
} from "./AlcalenBatch8CrudClient";
import { AlcalenPanelChrome } from "./AlcalenPanelChrome";

const MULTI_REGION_ENDPOINT = BATCH8_ENDPOINTS.f36;

interface MultiRegionCrudPanelProps {
  auth: Batch8AuthConfig;
}

interface MultiRegionDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  primaryRegion: string;
  replicationMode: string;
  failoverRtoSeconds: string;
}

const EMPTY_DRAFT: MultiRegionDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  primaryRegion: "us-east-1",
  replicationMode: "active-active",
  failoverRtoSeconds: "60",
};

function draftFromRecord(record: Batch8CrudRecord): MultiRegionDraft {
  const primaryRegion =
    typeof record.config.primaryRegion === "string" ? record.config.primaryRegion : EMPTY_DRAFT.primaryRegion;
  const replicationMode =
    typeof record.config.replicationMode === "string"
      ? record.config.replicationMode
      : EMPTY_DRAFT.replicationMode;
  const failoverRtoSeconds =
    typeof record.config.failoverRtoSeconds === "number" ||
    typeof record.config.failoverRtoSeconds === "string"
      ? String(record.config.failoverRtoSeconds)
      : EMPTY_DRAFT.failoverRtoSeconds;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    primaryRegion,
    replicationMode,
    failoverRtoSeconds,
  };
}

function buildMultiRegionConfig(draft: MultiRegionDraft): Record<string, unknown> {
  const parsedRto = Number(draft.failoverRtoSeconds);
  const failoverRtoSeconds = Number.isFinite(parsedRto) && parsedRto > 0 ? parsedRto : 60;
  return {
    primaryRegion: draft.primaryRegion.trim() || "us-east-1",
    replicationMode: draft.replicationMode.trim() || "active-active",
    failoverRtoSeconds,
  };
}

function useMultiRegionCrud(auth: Batch8AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch8CrudState, INITIAL_BATCH8_CRUD_STATE);
  const [draft, setDraft] = useState<MultiRegionDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch8CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f36");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load multi-region topologies.";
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
      const config = buildMultiRegionConfig(draft);
      try {
        const record = draft.id
          ? await client.update("f36", {
              id: draft.id,
              name: draft.name.trim(),
              status: draft.status,
              config,
              expectedVersion: draft.expectedVersion ?? undefined,
            })
          : await client.create("f36", { name: draft.name.trim(), status: draft.status, config });
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to save multi-region topology.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch8CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f36", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to delete multi-region topology.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface MultiRegionFormProps {
  draft: MultiRegionDraft;
  mutating: boolean;
  onChange: (next: MultiRegionDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function MultiRegionForm(props: MultiRegionFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  return (
    <form aria-label="Multi-Region Topology Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Topology Name
        <input
          aria-label="Topology Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Global Active-Active Mesh"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Primary Region
        <select
          aria-label="Primary Region"
          onChange={(event) => onChange({ ...draft, primaryRegion: event.target.value })}
          value={draft.primaryRegion}>
          <option value="us-east-1">US East (N. Virginia)</option>
          <option value="eu-west-1">EU West (Ireland)</option>
          <option value="ap-south-1">AP South (Mumbai)</option>
          <option value="ap-northeast-1">AP Northeast (Tokyo)</option>
        </select>
      </label>
      <label>
        Replication Mode
        <select
          aria-label="Replication Mode"
          onChange={(event) => onChange({ ...draft, replicationMode: event.target.value })}
          value={draft.replicationMode}>
          <option value="active-active">Active-Active</option>
          <option value="active-passive">Active-Passive</option>
          <option value="read-replica">Read Replica</option>
        </select>
      </label>
      <label>
        Failover RTO (seconds)
        <input
          aria-label="Failover RTO (seconds)"
          onChange={(event) => onChange({ ...draft, failoverRtoSeconds: event.target.value })}
          placeholder="60"
          type="text"
          value={draft.failoverRtoSeconds}
        />
      </label>
      <label>
        Status
        <select
          aria-label="Topology Status"
          onChange={(event) => onChange({ ...draft, status: event.target.value })}
          value={draft.status}>
          <option value="active">Active</option>
          <option value="paused">Paused</option>
          <option value="draft">Draft</option>
        </select>
      </label>
      <div className="alcalen-form-actions">
        <button disabled={mutating} type="submit">
          {draft.id ? "Update Topology" : "Create Topology"}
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

interface MultiRegionListProps {
  items: Batch8CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch8CrudRecord) => void;
  onDelete: (record: Batch8CrudRecord) => void;
}

function MultiRegionList(props: MultiRegionListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading multi-region topologies...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No multi-region topologies configured yet.</p>;
  }
  return (
    <ul aria-label="Multi-Region Topologies" className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong>{" "}
            <span>
              ({record.status}, v{record.version})
            </span>
            <p>
              Primary: {String(record.config.primaryRegion ?? "us-east-1")} | Mode:{" "}
              {String(record.config.replicationMode ?? "active-active")} | RTO:{" "}
              {String(record.config.failoverRtoSeconds ?? 60)}s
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

function MultiRegionCrudPanel(props: MultiRegionCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useMultiRegionCrud(props.auth);

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F36 Multi-Region Replication and Failover"
      className="alcalen-crud-panel"
      data-endpoint={MULTI_REGION_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F36: Multi-Region Replication & Failover"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Multi-region control plane healthy
        </p>
      )}
      <MultiRegionForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <MultiRegionList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { MULTI_REGION_ENDPOINT, MultiRegionCrudPanel };
export type { MultiRegionCrudPanelProps };
