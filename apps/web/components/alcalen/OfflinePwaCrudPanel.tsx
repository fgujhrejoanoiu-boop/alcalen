"use client";

import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import type { Batch7AuthConfig, Batch7CrudRecord } from "./AlcalenBatch7CrudClient";
import {
  BATCH7_ENDPOINTS,
  createBatch7CrudClient,
  INITIAL_BATCH7_CRUD_STATE,
  reduceBatch7CrudState,
} from "./AlcalenBatch7CrudClient";
import { AlcalenPanelChrome } from "./AlcalenPanelChrome";

const OFFLINE_PWA_ENDPOINT = BATCH7_ENDPOINTS.f34;

interface OfflinePwaCrudPanelProps {
  auth: Batch7AuthConfig;
}

interface OfflinePwaDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  syncStrategy: string;
  conflictResolution: string;
  maxCacheMb: string;
}

const EMPTY_DRAFT: OfflinePwaDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  syncStrategy: "background-sync",
  conflictResolution: "last-write-wins",
  maxCacheMb: "256",
};

function draftFromRecord(record: Batch7CrudRecord): OfflinePwaDraft {
  const syncStrategy =
    typeof record.config.syncStrategy === "string" ? record.config.syncStrategy : EMPTY_DRAFT.syncStrategy;
  const conflictResolution =
    typeof record.config.conflictResolution === "string"
      ? record.config.conflictResolution
      : EMPTY_DRAFT.conflictResolution;
  const maxCacheMb =
    typeof record.config.maxCacheMb === "number" ? String(record.config.maxCacheMb) : EMPTY_DRAFT.maxCacheMb;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    syncStrategy,
    conflictResolution,
    maxCacheMb,
  };
}

function buildOfflinePwaConfig(draft: OfflinePwaDraft): Record<string, unknown> {
  const cacheLimit = Number.parseInt(draft.maxCacheMb, 10);
  return {
    syncStrategy: draft.syncStrategy.trim() || "background-sync",
    conflictResolution: draft.conflictResolution.trim() || "last-write-wins",
    maxCacheMb: Number.isFinite(cacheLimit) && cacheLimit > 0 ? cacheLimit : 256,
  };
}

function useOfflinePwaCrud(auth: Batch7AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch7CrudState, INITIAL_BATCH7_CRUD_STATE);
  const [draft, setDraft] = useState<OfflinePwaDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch7CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f34");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load offline PWA profiles.";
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
      const config = buildOfflinePwaConfig(draft);
      try {
        const record = draft.id
          ? await client.update("f34", {
              id: draft.id,
              name: draft.name.trim(),
              status: draft.status,
              config,
              expectedVersion: draft.expectedVersion ?? undefined,
            })
          : await client.create("f34", { name: draft.name.trim(), status: draft.status, config });
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to save offline PWA profile.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch7CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f34", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to delete offline PWA profile.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface OfflinePwaFormProps {
  draft: OfflinePwaDraft;
  mutating: boolean;
  onChange: (next: OfflinePwaDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function OfflinePwaForm(props: OfflinePwaFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  return (
    <form aria-label="Offline PWA Sync Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Sync Profile Name
        <input
          aria-label="Sync Profile Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Field Mobile Sync"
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
          <option value="background-sync">Background Sync</option>
          <option value="manual-queue">Manual Queue</option>
          <option value="delta-polling">Delta Polling</option>
        </select>
      </label>
      <label>
        Conflict Resolution
        <select
          aria-label="Conflict Resolution"
          onChange={(event) => onChange({ ...draft, conflictResolution: event.target.value })}
          value={draft.conflictResolution}>
          <option value="last-write-wins">Last Write Wins</option>
          <option value="crdt-merge">CRDT Merge</option>
          <option value="server-authoritative">Server Authoritative</option>
        </select>
      </label>
      <label>
        Max Cache (MB)
        <input
          aria-label="Max Cache MB"
          min="16"
          onChange={(event) => onChange({ ...draft, maxCacheMb: event.target.value })}
          type="number"
          value={draft.maxCacheMb}
        />
      </label>
      <label>
        Status
        <select
          aria-label="Sync Status"
          onChange={(event) => onChange({ ...draft, status: event.target.value })}
          value={draft.status}>
          <option value="active">Active</option>
          <option value="paused">Paused</option>
          <option value="draft">Draft</option>
        </select>
      </label>
      <div className="alcalen-form-actions">
        <button disabled={mutating} type="submit">
          {draft.id ? "Update Sync Profile" : "Create Sync Profile"}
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

interface OfflinePwaListProps {
  items: Batch7CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch7CrudRecord) => void;
  onDelete: (record: Batch7CrudRecord) => void;
}

function OfflinePwaList(props: OfflinePwaListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading offline PWA profiles...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No offline PWA profiles configured yet.</p>;
  }
  return (
    <ul aria-label="Offline PWA Profiles" className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong>{" "}
            <span>
              ({record.status}, v{record.version})
            </span>
            <p>
              Strategy: {String(record.config.syncStrategy ?? "background-sync")} | Conflicts:{" "}
              {String(record.config.conflictResolution ?? "last-write-wins")} | Cache:{" "}
              {String(record.config.maxCacheMb ?? 256)} MB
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

function OfflinePwaCrudPanel(props: OfflinePwaCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useOfflinePwaCrud(props.auth);

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F34 Offline-First PWA Sync Engine"
      className="alcalen-crud-panel"
      data-endpoint={OFFLINE_PWA_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F34: Offline-First PWA Sync"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Offline PWA sync control plane healthy
        </p>
      )}
      <OfflinePwaForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <OfflinePwaList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { OFFLINE_PWA_ENDPOINT, OfflinePwaCrudPanel };
export type { OfflinePwaCrudPanelProps };
