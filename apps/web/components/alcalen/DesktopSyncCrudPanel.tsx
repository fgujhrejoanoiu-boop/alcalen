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

const DESKTOP_SYNC_ENDPOINT = BATCH8_ENDPOINTS.f39;

interface DesktopSyncCrudPanelProps {
  auth: Batch8AuthConfig;
}

interface DesktopSyncDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  conflictPolicy: string;
  syncIntervalSeconds: string;
  deviceChannel: string;
}

const EMPTY_DRAFT: DesktopSyncDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  conflictPolicy: "last-write-wins",
  syncIntervalSeconds: "30",
  deviceChannel: "stable",
};

function draftFromRecord(record: Batch8CrudRecord): DesktopSyncDraft {
  const conflictPolicy =
    typeof record.config.conflictPolicy === "string"
      ? record.config.conflictPolicy
      : EMPTY_DRAFT.conflictPolicy;
  const syncIntervalSeconds =
    typeof record.config.syncIntervalSeconds === "number" ||
    typeof record.config.syncIntervalSeconds === "string"
      ? String(record.config.syncIntervalSeconds)
      : EMPTY_DRAFT.syncIntervalSeconds;
  const deviceChannel =
    typeof record.config.deviceChannel === "string" ? record.config.deviceChannel : EMPTY_DRAFT.deviceChannel;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    conflictPolicy,
    syncIntervalSeconds,
    deviceChannel,
  };
}

function buildDesktopSyncConfig(draft: DesktopSyncDraft): Record<string, unknown> {
  const parsedInterval = Number(draft.syncIntervalSeconds);
  const syncIntervalSeconds = Number.isFinite(parsedInterval) && parsedInterval > 0 ? parsedInterval : 30;
  return {
    conflictPolicy: draft.conflictPolicy.trim() || "last-write-wins",
    syncIntervalSeconds,
    deviceChannel: draft.deviceChannel.trim() || "stable",
  };
}

function useDesktopSyncCrud(auth: Batch8AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch8CrudState, INITIAL_BATCH8_CRUD_STATE);
  const [draft, setDraft] = useState<DesktopSyncDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch8CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f39");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load desktop sync profiles.";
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
      const config = buildDesktopSyncConfig(draft);
      try {
        const record = draft.id
          ? await client.update("f39", {
              id: draft.id,
              name: draft.name.trim(),
              status: draft.status,
              config,
              expectedVersion: draft.expectedVersion ?? undefined,
            })
          : await client.create("f39", { name: draft.name.trim(), status: draft.status, config });
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to save desktop sync profile.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch8CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f39", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to delete desktop sync profile.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface DesktopSyncFormProps {
  draft: DesktopSyncDraft;
  mutating: boolean;
  onChange: (next: DesktopSyncDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function DesktopSyncForm(props: DesktopSyncFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  return (
    <form aria-label="Desktop Sync Profile Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Profile Name
        <input
          aria-label="Profile Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Workstation Delta Sync"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Conflict Policy
        <select
          aria-label="Conflict Policy"
          onChange={(event) => onChange({ ...draft, conflictPolicy: event.target.value })}
          value={draft.conflictPolicy}>
          <option value="last-write-wins">Last Write Wins</option>
          <option value="keep-both">Keep Both</option>
          <option value="server-authoritative">Server Authoritative</option>
          <option value="manual-review">Manual Review</option>
        </select>
      </label>
      <label>
        Sync Interval (seconds)
        <input
          aria-label="Sync Interval (seconds)"
          onChange={(event) => onChange({ ...draft, syncIntervalSeconds: event.target.value })}
          placeholder="30"
          type="text"
          value={draft.syncIntervalSeconds}
        />
      </label>
      <label>
        Device Channel
        <select
          aria-label="Device Channel"
          onChange={(event) => onChange({ ...draft, deviceChannel: event.target.value })}
          value={draft.deviceChannel}>
          <option value="stable">Stable</option>
          <option value="beta">Beta</option>
          <option value="enterprise-lts">Enterprise LTS</option>
        </select>
      </label>
      <label>
        Status
        <select
          aria-label="Profile Status"
          onChange={(event) => onChange({ ...draft, status: event.target.value })}
          value={draft.status}>
          <option value="active">Active</option>
          <option value="paused">Paused</option>
          <option value="draft">Draft</option>
        </select>
      </label>
      <div className="alcalen-form-actions">
        <button disabled={mutating} type="submit">
          {draft.id ? "Update Profile" : "Create Profile"}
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

interface DesktopSyncListProps {
  items: Batch8CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch8CrudRecord) => void;
  onDelete: (record: Batch8CrudRecord) => void;
}

function DesktopSyncList(props: DesktopSyncListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading desktop sync profiles...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No desktop sync profiles configured yet.</p>;
  }
  return (
    <ul aria-label="Desktop Sync Profiles" className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong>{" "}
            <span>
              ({record.status}, v{record.version})
            </span>
            <p>
              Conflict: {String(record.config.conflictPolicy ?? "last-write-wins")} | Interval:{" "}
              {String(record.config.syncIntervalSeconds ?? 30)}s | Channel:{" "}
              {String(record.config.deviceChannel ?? "stable")}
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

function DesktopSyncCrudPanel(props: DesktopSyncCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useDesktopSyncCrud(props.auth);

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F39 Desktop Client Sync"
      className="alcalen-crud-panel"
      data-endpoint={DESKTOP_SYNC_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F39: Desktop Client Sync"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Desktop sync service healthy
        </p>
      )}
      <DesktopSyncForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <DesktopSyncList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { DESKTOP_SYNC_ENDPOINT, DesktopSyncCrudPanel };
export type { DesktopSyncCrudPanelProps };
