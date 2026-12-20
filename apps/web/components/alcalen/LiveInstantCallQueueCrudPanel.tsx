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

const LIVE_INSTANT_CALL_QUEUE_ENDPOINT = BATCH12_ENDPOINTS.f59;

interface LiveInstantCallQueueCrudPanelProps {
  auth: Batch12AuthConfig;
}

interface LiveInstantCallQueueDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  routingMode: string;
  maxWaitSeconds: string;
  fallbackToBookingLink: boolean;
}

const EMPTY_DRAFT: LiveInstantCallQueueDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  routingMode: "longest_idle",
  maxWaitSeconds: "45",
  fallbackToBookingLink: true,
};

function draftFromRecord(record: Batch12CrudRecord): LiveInstantCallQueueDraft {
  const routingMode =
    typeof record.config.routingMode === "string" ? record.config.routingMode : EMPTY_DRAFT.routingMode;
  let maxWaitSeconds = EMPTY_DRAFT.maxWaitSeconds;
  if (typeof record.config.maxWaitSeconds === "number" || typeof record.config.maxWaitSeconds === "string") {
    maxWaitSeconds = String(record.config.maxWaitSeconds);
  }
  const fallbackToBookingLink =
    typeof record.config.fallbackToBookingLink === "boolean"
      ? record.config.fallbackToBookingLink
      : EMPTY_DRAFT.fallbackToBookingLink;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    routingMode,
    maxWaitSeconds,
    fallbackToBookingLink,
  };
}

function buildLiveInstantCallQueueConfig(draft: LiveInstantCallQueueDraft): Record<string, unknown> {
  const parsedWait = Number(draft.maxWaitSeconds);
  const maxWaitSeconds = Number.isFinite(parsedWait) && parsedWait > 0 ? parsedWait : 45;
  return {
    routingMode: draft.routingMode.trim() || "longest_idle",
    maxWaitSeconds,
    fallbackToBookingLink: draft.fallbackToBookingLink,
  };
}

function useLiveInstantCallQueueCrud(auth: Batch12AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch12CrudState, INITIAL_BATCH12_CRUD_STATE);
  const [draft, setDraft] = useState<LiveInstantCallQueueDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch12CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f59");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to load live instant call queue policies.";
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
      const config = buildLiveInstantCallQueueConfig(draft);
      try {
        let record: Batch12CrudRecord;
        if (draft.id) {
          record = await client.update("f59", {
            id: draft.id,
            name: draft.name.trim(),
            status: draft.status,
            config,
            expectedVersion: draft.expectedVersion ?? undefined,
          });
        } else {
          record = await client.create("f59", {
            name: draft.name.trim(),
            status: draft.status,
            config,
          });
        }
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to save live instant call queue policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch12CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f59", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to delete live instant call queue policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface LiveInstantCallQueueFormProps {
  draft: LiveInstantCallQueueDraft;
  mutating: boolean;
  onChange: (next: LiveInstantCallQueueDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function LiveInstantCallQueueForm(props: LiveInstantCallQueueFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  const submitLabel = draft.id ? "Update Call Queue" : "Create Call Queue";
  return (
    <form aria-label="Live Instant Call Queue Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Queue Name
        <input
          aria-label="Queue Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Enterprise Sales Talk Now"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Routing Mode
        <select
          aria-label="Routing Mode"
          onChange={(event) => onChange({ ...draft, routingMode: event.target.value })}
          value={draft.routingMode}>
          <option value="longest_idle">Longest Idle</option>
          <option value="round_robin">Round Robin</option>
          <option value="simultaneous_ring">Simultaneous Ring</option>
        </select>
      </label>
      <label>
        Max Wait Seconds
        <input
          aria-label="Max Wait Seconds"
          onChange={(event) => onChange({ ...draft, maxWaitSeconds: event.target.value })}
          placeholder="45"
          type="text"
          value={draft.maxWaitSeconds}
        />
      </label>
      <label>
        <input
          aria-label="Fallback To Booking Link"
          checked={draft.fallbackToBookingLink}
          onChange={(event) => onChange({ ...draft, fallbackToBookingLink: event.target.checked })}
          type="checkbox"
        />
        Fallback To Booking Link
      </label>
      <label>
        Status
        <select
          aria-label="Call Queue Status"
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

interface LiveInstantCallQueueListProps {
  items: Batch12CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch12CrudRecord) => void;
  onDelete: (record: Batch12CrudRecord) => void;
}

function LiveInstantCallQueueList(props: LiveInstantCallQueueListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading live instant call queues...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No live instant call queues configured yet.</p>;
  }
  return (
    <ul aria-label="Live Instant Call Queues" className="alcalen-record-list">
      {props.items.map((record) => {
        const fallbackLabel = record.config.fallbackToBookingLink === false ? "Disabled" : "Enabled";
        return (
          <li className="alcalen-record-row" key={record.id}>
            <div>
              <strong>{record.name}</strong>{" "}
              <span>
                ({record.status}, v{record.version})
              </span>
              <p>
                Routing: {String(record.config.routingMode ?? "longest_idle")} | Max Wait:{" "}
                {String(record.config.maxWaitSeconds ?? 45)}s | Fallback: {fallbackLabel}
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

function LiveInstantCallQueueCrudPanel(props: LiveInstantCallQueueCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useLiveInstantCallQueueCrud(
    props.auth
  );

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F59 Live Instant Call Queue"
      className="alcalen-crud-panel"
      data-endpoint={LIVE_INSTANT_CALL_QUEUE_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F59: Live Instant Call Queue"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Live instant call queue healthy
        </p>
      )}
      <LiveInstantCallQueueForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <LiveInstantCallQueueList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { LIVE_INSTANT_CALL_QUEUE_ENDPOINT, LiveInstantCallQueueCrudPanel };
export type { LiveInstantCallQueueCrudPanelProps };
