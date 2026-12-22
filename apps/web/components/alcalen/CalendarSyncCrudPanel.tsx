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

const CALENDAR_SYNC_ENDPOINT = BATCH10_ENDPOINTS.f46;

interface CalendarSyncCrudPanelProps {
  auth: Batch10AuthConfig;
}

interface CalendarSyncDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  protocol: string;
  syncIntervalMinutes: string;
  conflictPolicy: string;
}

const EMPTY_DRAFT: CalendarSyncDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  protocol: "caldav",
  syncIntervalMinutes: "5",
  conflictPolicy: "remote-wins",
};

function draftFromRecord(record: Batch10CrudRecord): CalendarSyncDraft {
  const protocol = typeof record.config.protocol === "string" ? record.config.protocol : EMPTY_DRAFT.protocol;
  const syncIntervalMinutes =
    typeof record.config.syncIntervalMinutes === "number" ||
    typeof record.config.syncIntervalMinutes === "string"
      ? String(record.config.syncIntervalMinutes)
      : EMPTY_DRAFT.syncIntervalMinutes;
  const conflictPolicy =
    typeof record.config.conflictPolicy === "string"
      ? record.config.conflictPolicy
      : EMPTY_DRAFT.conflictPolicy;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    protocol,
    syncIntervalMinutes,
    conflictPolicy,
  };
}

function buildCalendarSyncConfig(draft: CalendarSyncDraft): Record<string, unknown> {
  const parsedInterval = Number(draft.syncIntervalMinutes);
  const syncIntervalMinutes = Number.isFinite(parsedInterval) && parsedInterval > 0 ? parsedInterval : 5;
  return {
    protocol: draft.protocol.trim() || "caldav",
    syncIntervalMinutes,
    conflictPolicy: draft.conflictPolicy.trim() || "remote-wins",
  };
}

function useCalendarSyncCrud(auth: Batch10AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch10CrudState, INITIAL_BATCH10_CRUD_STATE);
  const [draft, setDraft] = useState<CalendarSyncDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch10CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f46");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load calendar sync profiles.";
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
      const config = buildCalendarSyncConfig(draft);
      try {
        const record = draft.id
          ? await client.update("f46", {
              id: draft.id,
              name: draft.name.trim(),
              status: draft.status,
              config,
              expectedVersion: draft.expectedVersion ?? undefined,
            })
          : await client.create("f46", { name: draft.name.trim(), status: draft.status, config });
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to save calendar sync profile.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch10CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f46", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to delete calendar sync profile.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface CalendarSyncFormProps {
  draft: CalendarSyncDraft;
  mutating: boolean;
  onChange: (next: CalendarSyncDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function CalendarSyncForm(props: CalendarSyncFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  return (
    <form aria-label="Managed Calendar Sync Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Sync Profile Name
        <input
          aria-label="Sync Profile Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Corporate Exchange CalDAV Bridge"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Sync Protocol
        <select
          aria-label="Sync Protocol"
          onChange={(event) => onChange({ ...draft, protocol: event.target.value })}
          value={draft.protocol}>
          <option value="caldav">CalDAV</option>
          <option value="ews">Exchange Web Services (EWS)</option>
          <option value="jmap">JMAP Calendars</option>
        </select>
      </label>
      <label>
        Sync Interval (Minutes)
        <input
          aria-label="Sync Interval Minutes"
          onChange={(event) => onChange({ ...draft, syncIntervalMinutes: event.target.value })}
          placeholder="5"
          type="text"
          value={draft.syncIntervalMinutes}
        />
      </label>
      <label>
        Conflict Policy
        <select
          aria-label="Conflict Policy"
          onChange={(event) => onChange({ ...draft, conflictPolicy: event.target.value })}
          value={draft.conflictPolicy}>
          <option value="remote-wins">Remote Wins</option>
          <option value="local-wins">Local Wins</option>
          <option value="manual-review">Manual Review</option>
        </select>
      </label>
      <label>
        Status
        <select
          aria-label="Sync Profile Status"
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

interface CalendarSyncListProps {
  items: Batch10CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch10CrudRecord) => void;
  onDelete: (record: Batch10CrudRecord) => void;
}

function CalendarSyncList(props: CalendarSyncListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading calendar sync profiles...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No calendar sync profiles configured yet.</p>;
  }
  return (
    <ul aria-label="Managed Calendar Sync Profiles" className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong>{" "}
            <span>
              ({record.status}, v{record.version})
            </span>
            <p>
              Protocol: {String(record.config.protocol ?? "caldav")} | Interval:{" "}
              {String(record.config.syncIntervalMinutes ?? 5)}m | Conflict:{" "}
              {String(record.config.conflictPolicy ?? "remote-wins")}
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

function CalendarSyncCrudPanel(props: CalendarSyncCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useCalendarSyncCrud(props.auth);

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F46 Managed Calendar Sync Engine"
      className="alcalen-crud-panel"
      data-endpoint={CALENDAR_SYNC_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F46: Managed Calendar Sync Engine"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Managed calendar sync engine healthy
        </p>
      )}
      <CalendarSyncForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <CalendarSyncList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { CALENDAR_SYNC_ENDPOINT, CalendarSyncCrudPanel };
export type { CalendarSyncCrudPanelProps };
