"use client";

import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import type { Batch6AuthConfig, Batch6CrudRecord } from "./AlcalenBatch6CrudClient";
import {
  BATCH6_ENDPOINTS,
  createBatch6CrudClient,
  INITIAL_BATCH6_CRUD_STATE,
  reduceBatch6CrudState,
} from "./AlcalenBatch6CrudClient";
import { AlcalenPanelChrome } from "./AlcalenPanelChrome";

const LIGHTRAG_GRAPH_ENDPOINT = BATCH6_ENDPOINTS.f28;

interface LightragGraphCrudPanelProps {
  auth: Batch6AuthConfig;
}

interface LightragGraphDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  indexMode: string;
  maxHops: string;
  chunkSize: string;
}

const EMPTY_DRAFT: LightragGraphDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  indexMode: "hybrid",
  maxHops: "2",
  chunkSize: "512",
};

function draftFromRecord(record: Batch6CrudRecord): LightragGraphDraft {
  const indexMode =
    typeof record.config.indexMode === "string" ? record.config.indexMode : EMPTY_DRAFT.indexMode;
  const maxHops =
    typeof record.config.maxHops === "number" ? String(record.config.maxHops) : EMPTY_DRAFT.maxHops;
  const chunkSize =
    typeof record.config.chunkSize === "number" ? String(record.config.chunkSize) : EMPTY_DRAFT.chunkSize;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    indexMode,
    maxHops,
    chunkSize,
  };
}

function buildLightragGraphConfig(draft: LightragGraphDraft): Record<string, unknown> {
  const hops = Number.parseInt(draft.maxHops, 10);
  const chunk = Number.parseInt(draft.chunkSize, 10);
  return {
    indexMode: draft.indexMode.trim() || "hybrid",
    maxHops: Number.isFinite(hops) && hops > 0 ? hops : 2,
    chunkSize: Number.isFinite(chunk) && chunk >= 64 ? chunk : 512,
  };
}

function useLightragGraphCrud(auth: Batch6AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch6CrudState, INITIAL_BATCH6_CRUD_STATE);
  const [draft, setDraft] = useState<LightragGraphDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch6CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f28");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load LightRAG graph indexes.";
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
      const config = buildLightragGraphConfig(draft);
      try {
        const record = draft.id
          ? await client.update("f28", {
              id: draft.id,
              name: draft.name.trim(),
              status: draft.status,
              config,
              expectedVersion: draft.expectedVersion ?? undefined,
            })
          : await client.create("f28", { name: draft.name.trim(), status: draft.status, config });
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to save LightRAG graph index.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch6CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f28", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to delete LightRAG graph index.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface LightragGraphFormProps {
  draft: LightragGraphDraft;
  mutating: boolean;
  onChange: (next: LightragGraphDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function LightragGraphForm(props: LightragGraphFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  return (
    <form aria-label="LightRAG Graph Index Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Graph Name
        <input
          aria-label="Graph Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Workspace Entity Graph"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Index Mode
        <select
          aria-label="Index Mode"
          onChange={(event) => onChange({ ...draft, indexMode: event.target.value })}
          value={draft.indexMode}>
          <option value="hybrid">Hybrid</option>
          <option value="local">Local</option>
          <option value="global">Global</option>
        </select>
      </label>
      <label>
        Max Hops
        <input
          aria-label="Max Hops"
          min="1"
          onChange={(event) => onChange({ ...draft, maxHops: event.target.value })}
          type="number"
          value={draft.maxHops}
        />
      </label>
      <label>
        Chunk Size (tokens)
        <input
          aria-label="Chunk Size Tokens"
          min="64"
          onChange={(event) => onChange({ ...draft, chunkSize: event.target.value })}
          type="number"
          value={draft.chunkSize}
        />
      </label>
      <label>
        Status
        <select
          aria-label="Graph Status"
          onChange={(event) => onChange({ ...draft, status: event.target.value })}
          value={draft.status}>
          <option value="active">Active</option>
          <option value="paused">Paused</option>
          <option value="draft">Draft</option>
        </select>
      </label>
      <div className="alcalen-form-actions">
        <button disabled={mutating} type="submit">
          {draft.id ? "Update Graph Index" : "Create Graph Index"}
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

interface LightragGraphListProps {
  items: Batch6CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch6CrudRecord) => void;
  onDelete: (record: Batch6CrudRecord) => void;
}

function LightragGraphList(props: LightragGraphListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading LightRAG graph indexes...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No LightRAG graph indexes configured yet.</p>;
  }
  return (
    <ul aria-label="LightRAG Graph Indexes" className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong>{" "}
            <span>
              ({record.status}, v{record.version})
            </span>
            <p>
              Mode: {String(record.config.indexMode ?? "hybrid")} | Hops: {String(record.config.maxHops ?? 2)}{" "}
              | Chunk: {String(record.config.chunkSize ?? 512)}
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

function LightragGraphCrudPanel(props: LightragGraphCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useLightragGraphCrud(
    props.auth
  );

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F28 LightRAG Knowledge Graph Indexing"
      className="alcalen-crud-panel"
      data-endpoint={LIGHTRAG_GRAPH_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F28: LightRAG Knowledge Graph Indexing"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          LightRAG graph control plane healthy
        </p>
      )}
      <LightragGraphForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <LightragGraphList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { LIGHTRAG_GRAPH_ENDPOINT, LightragGraphCrudPanel };
export type { LightragGraphCrudPanelProps };
