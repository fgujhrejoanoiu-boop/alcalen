"use client";

import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import type { Batch5AuthConfig, Batch5CrudRecord } from "./AlcalenBatch5CrudClient";
import {
  BATCH5_ENDPOINTS,
  createBatch5CrudClient,
  INITIAL_BATCH5_CRUD_STATE,
  reduceBatch5CrudState,
} from "./AlcalenBatch5CrudClient";
import { AlcalenPanelChrome } from "./AlcalenPanelChrome";

const CRDT_COLLAB_ENDPOINT = BATCH5_ENDPOINTS.f22;

interface CrdtCollabCrudPanelProps {
  auth: Batch5AuthConfig;
}

interface CrdtCollabDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  syncStrategy: string;
  maxPeers: string;
  compactionIntervalSeconds: string;
}

const EMPTY_DRAFT: CrdtCollabDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  syncStrategy: "yjs-delta",
  maxPeers: "50",
  compactionIntervalSeconds: "120",
};

function draftFromRecord(record: Batch5CrudRecord): CrdtCollabDraft {
  const syncStrategy =
    typeof record.config.syncStrategy === "string" ? record.config.syncStrategy : EMPTY_DRAFT.syncStrategy;
  const maxPeers =
    typeof record.config.maxPeers === "number" ? String(record.config.maxPeers) : EMPTY_DRAFT.maxPeers;
  const compactionIntervalSeconds =
    typeof record.config.compactionIntervalSeconds === "number"
      ? String(record.config.compactionIntervalSeconds)
      : EMPTY_DRAFT.compactionIntervalSeconds;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    syncStrategy,
    maxPeers,
    compactionIntervalSeconds,
  };
}

function buildCrdtCollabConfig(draft: CrdtCollabDraft): Record<string, unknown> {
  const maxPeers = Number.parseInt(draft.maxPeers, 10);
  const compaction = Number.parseInt(draft.compactionIntervalSeconds, 10);
  return {
    syncStrategy: draft.syncStrategy.trim() || "yjs-delta",
    maxPeers: Number.isFinite(maxPeers) && maxPeers > 0 ? maxPeers : 50,
    compactionIntervalSeconds: Number.isFinite(compaction) && compaction > 0 ? compaction : 120,
  };
}

function useCrdtCollabCrud(auth: Batch5AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch5CrudState, INITIAL_BATCH5_CRUD_STATE);
  const [draft, setDraft] = useState<CrdtCollabDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch5CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f22");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load CRDT collab rooms.";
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
      const config = buildCrdtCollabConfig(draft);
      try {
        const record = draft.id
          ? await client.update("f22", {
              id: draft.id,
              name: draft.name.trim(),
              status: draft.status,
              config,
              expectedVersion: draft.expectedVersion ?? undefined,
            })
          : await client.create("f22", { name: draft.name.trim(), status: draft.status, config });
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to save CRDT collab room.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch5CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f22", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to delete CRDT collab room.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface CrdtCollabFormProps {
  draft: CrdtCollabDraft;
  mutating: boolean;
  onChange: (next: CrdtCollabDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function CrdtCollabForm(props: CrdtCollabFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  return (
    <form aria-label="CRDT Collab Room Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Room Name
        <input
          aria-label="Room Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Q4 Planning Whiteboard Room"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Sync Strategy
        <select
          aria-label="Sync Strategy"
          onChange={(event) => onChange({ ...draft, syncStrategy: event.target.value })}
          value={draft.syncStrategy}>
          <option value="yjs-delta">Yjs Delta State</option>
          <option value="automerge-op">Automerge Op-Log</option>
          <option value="lww-register">LWW Register</option>
        </select>
      </label>
      <label>
        Max Peers
        <input
          aria-label="Max Peers"
          min="1"
          onChange={(event) => onChange({ ...draft, maxPeers: event.target.value })}
          type="number"
          value={draft.maxPeers}
        />
      </label>
      <label>
        Compaction Interval (seconds)
        <input
          aria-label="Compaction Interval Seconds"
          min="1"
          onChange={(event) => onChange({ ...draft, compactionIntervalSeconds: event.target.value })}
          type="number"
          value={draft.compactionIntervalSeconds}
        />
      </label>
      <label>
        Status
        <select
          aria-label="Room Status"
          onChange={(event) => onChange({ ...draft, status: event.target.value })}
          value={draft.status}>
          <option value="active">Active</option>
          <option value="read-only">Read-Only</option>
          <option value="archived">Archived</option>
        </select>
      </label>
      <div className="alcalen-form-actions">
        <button disabled={mutating} type="submit">
          {draft.id ? "Update Collab Room" : "Create Collab Room"}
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

interface CrdtCollabListProps {
  items: Batch5CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch5CrudRecord) => void;
  onDelete: (record: Batch5CrudRecord) => void;
}

function CrdtCollabList(props: CrdtCollabListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading CRDT collaboration rooms...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No CRDT collaboration rooms configured yet.</p>;
  }
  return (
    <ul aria-label="CRDT Collaboration Rooms" className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong>{" "}
            <span>
              ({record.status}, v{record.version})
            </span>
            <p>
              Strategy: {String(record.config.syncStrategy ?? "yjs-delta")} | Max Peers:{" "}
              {String(record.config.maxPeers ?? 50)} | Compaction:{" "}
              {String(record.config.compactionIntervalSeconds ?? 120)}s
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

function CrdtCollabCrudPanel(props: CrdtCollabCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useCrdtCollabCrud(props.auth);

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F22 CRDT Multiplayer Co-Editing"
      className="alcalen-crud-panel"
      data-endpoint={CRDT_COLLAB_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F22: CRDT Multiplayer Co-Editing"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          CRDT sync mesh healthy
        </p>
      )}
      <CrdtCollabForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <CrdtCollabList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { CRDT_COLLAB_ENDPOINT, CrdtCollabCrudPanel };
export type { CrdtCollabCrudPanelProps };
