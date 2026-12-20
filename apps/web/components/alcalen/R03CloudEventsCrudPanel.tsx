"use client";

import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import type { Batch3AuthConfig, Batch3CrudRecord } from "./AlcalenBatch3CrudClient";
import {
  BATCH3_ENDPOINTS,
  createBatch3CrudClient,
  INITIAL_BATCH3_CRUD_STATE,
  reduceBatch3CrudState,
} from "./AlcalenBatch3CrudClient";
import { AlcalenPanelChrome } from "./AlcalenPanelChrome";

const R03_CLOUDEVENTS_ENDPOINT = BATCH3_ENDPOINTS.f13;

interface R03CloudEventsCrudPanelProps {
  auth: Batch3AuthConfig;
}

interface CloudEventsDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  eventTypeFilter: string;
  sinkUrl: string;
  maxRetries: string;
}

const EMPTY_DRAFT: CloudEventsDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  eventTypeFilter: "com.alcalen.booking.created",
  sinkUrl: "https://events.example.com/ingest",
  maxRetries: "3",
};

function draftFromRecord(record: Batch3CrudRecord): CloudEventsDraft {
  const eventTypeFilter =
    typeof record.config.eventTypeFilter === "string"
      ? record.config.eventTypeFilter
      : EMPTY_DRAFT.eventTypeFilter;
  const sinkUrl = typeof record.config.sinkUrl === "string" ? record.config.sinkUrl : EMPTY_DRAFT.sinkUrl;
  const maxRetries =
    typeof record.config.maxRetries === "number" ? String(record.config.maxRetries) : EMPTY_DRAFT.maxRetries;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    eventTypeFilter,
    sinkUrl,
    maxRetries,
  };
}

function useR03CloudEventsCrud(auth: Batch3AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch3CrudState, INITIAL_BATCH3_CRUD_STATE);
  const [draft, setDraft] = useState<CloudEventsDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch3CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f13");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load CloudEvents subscriptions.";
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
      const config = {
        eventTypeFilter: draft.eventTypeFilter.trim() || "com.alcalen.booking.created",
        sinkUrl: draft.sinkUrl.trim(),
        maxRetries: Number(draft.maxRetries) || 3,
      };
      try {
        const record = draft.id
          ? await client.update("f13", {
              id: draft.id,
              name: draft.name.trim(),
              status: draft.status,
              config,
              expectedVersion: draft.expectedVersion ?? undefined,
            })
          : await client.create("f13", {
              name: draft.name.trim(),
              status: draft.status,
              config,
            });
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to save CloudEvents subscription.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch3CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f13", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to delete CloudEvents subscription.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface CloudEventsFormProps {
  draft: CloudEventsDraft;
  mutating: boolean;
  onChange: (next: CloudEventsDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function CloudEventsForm(props: CloudEventsFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  return (
    <form aria-label="CloudEvents Bridge Subscription Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Subscription Name
        <input
          aria-label="Subscription Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Booking Created Webhook Sink"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Event Type Filter
        <input
          aria-label="Event Type Filter"
          onChange={(event) => onChange({ ...draft, eventTypeFilter: event.target.value })}
          type="text"
          value={draft.eventTypeFilter}
        />
      </label>
      <label>
        Target Sink URL
        <input
          aria-label="Target Sink URL"
          onChange={(event) => onChange({ ...draft, sinkUrl: event.target.value })}
          type="url"
          value={draft.sinkUrl}
        />
      </label>
      <label>
        Max Retries
        <input
          aria-label="Maximum Retry Attempts"
          max="10"
          min="0"
          onChange={(event) => onChange({ ...draft, maxRetries: event.target.value })}
          type="number"
          value={draft.maxRetries}
        />
      </label>
      <label>
        Status
        <select
          aria-label="Subscription Status"
          onChange={(event) => onChange({ ...draft, status: event.target.value })}
          value={draft.status}>
          <option value="active">Active</option>
          <option value="paused">Paused</option>
          <option value="draft">Draft</option>
        </select>
      </label>
      <div className="alcalen-form-actions">
        <button disabled={mutating} type="submit">
          {draft.id ? "Update Subscription" : "Create Subscription"}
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

interface CloudEventsListProps {
  items: Batch3CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch3CrudRecord) => void;
  onDelete: (record: Batch3CrudRecord) => void;
}

function CloudEventsList(props: CloudEventsListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading CloudEvents bridge subscriptions...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No CloudEvents bridge subscriptions configured yet.</p>;
  }
  return (
    <ul aria-label="CloudEvents Bridge Subscriptions" className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong>{" "}
            <span>
              ({record.status}, v{record.version})
            </span>
            <p>
              Event: {String(record.config.eventTypeFilter ?? "com.alcalen.booking.created")} | Sink:{" "}
              {String(record.config.sinkUrl ?? "unconfigured")}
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

function R03CloudEventsCrudPanel(props: R03CloudEventsCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useR03CloudEventsCrud(
    props.auth
  );

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F13 CloudEvents Bridge"
      className="alcalen-crud-panel"
      data-endpoint={R03_CLOUDEVENTS_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F13: R03 CloudEvents Bridge"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          CloudEvents bridge healthy
        </p>
      )}
      <CloudEventsForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <CloudEventsList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { R03_CLOUDEVENTS_ENDPOINT, R03CloudEventsCrudPanel };
export type { R03CloudEventsCrudPanelProps };
