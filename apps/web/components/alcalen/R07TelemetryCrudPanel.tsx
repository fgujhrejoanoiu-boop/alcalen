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

const R07_TELEMETRY_ENDPOINT = BATCH3_ENDPOINTS.f11;

interface R07TelemetryCrudPanelProps {
  auth: Batch3AuthConfig;
}

interface TelemetryDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  meterScope: string;
  flushIntervalMs: string;
  sampleRate: string;
}

const EMPTY_DRAFT: TelemetryDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  meterScope: "api.requests",
  flushIntervalMs: "5000",
  sampleRate: "1.0",
};

function draftFromRecord(record: Batch3CrudRecord): TelemetryDraft {
  const meterScope =
    typeof record.config.meterScope === "string" ? record.config.meterScope : EMPTY_DRAFT.meterScope;
  const flushIntervalMs =
    typeof record.config.flushIntervalMs === "number"
      ? String(record.config.flushIntervalMs)
      : EMPTY_DRAFT.flushIntervalMs;
  const sampleRate =
    typeof record.config.sampleRate === "number" ? String(record.config.sampleRate) : EMPTY_DRAFT.sampleRate;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    meterScope,
    flushIntervalMs,
    sampleRate,
  };
}

function useR07TelemetryCrud(auth: Batch3AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch3CrudState, INITIAL_BATCH3_CRUD_STATE);
  const [draft, setDraft] = useState<TelemetryDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch3CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f11");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load telemetry meters.";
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
        meterScope: draft.meterScope.trim() || "api.requests",
        flushIntervalMs: Number(draft.flushIntervalMs) || 5000,
        sampleRate: Number(draft.sampleRate) || 1.0,
      };
      try {
        const record = draft.id
          ? await client.update("f11", {
              id: draft.id,
              name: draft.name.trim(),
              status: draft.status,
              config,
              expectedVersion: draft.expectedVersion ?? undefined,
            })
          : await client.create("f11", {
              name: draft.name.trim(),
              status: draft.status,
              config,
            });
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to save telemetry meter.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch3CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f11", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to delete telemetry meter.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface TelemetryFormProps {
  draft: TelemetryDraft;
  mutating: boolean;
  onChange: (next: TelemetryDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function TelemetryForm(props: TelemetryFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  return (
    <form aria-label="Telemetry Metering Policy Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Meter Name
        <input
          aria-label="Meter Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Booking API Latency & Quota Meter"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Meter Scope
        <input
          aria-label="Meter Scope"
          onChange={(event) => onChange({ ...draft, meterScope: event.target.value })}
          type="text"
          value={draft.meterScope}
        />
      </label>
      <label>
        Flush Interval (ms)
        <input
          aria-label="Flush Interval in Milliseconds"
          min="100"
          onChange={(event) => onChange({ ...draft, flushIntervalMs: event.target.value })}
          step="100"
          type="number"
          value={draft.flushIntervalMs}
        />
      </label>
      <label>
        Sample Rate
        <input
          aria-label="Telemetry Sample Rate"
          max="1"
          min="0"
          onChange={(event) => onChange({ ...draft, sampleRate: event.target.value })}
          step="0.05"
          type="number"
          value={draft.sampleRate}
        />
      </label>
      <label>
        Status
        <select
          aria-label="Meter Status"
          onChange={(event) => onChange({ ...draft, status: event.target.value })}
          value={draft.status}>
          <option value="active">Active</option>
          <option value="paused">Paused</option>
          <option value="draft">Draft</option>
        </select>
      </label>
      <div className="alcalen-form-actions">
        <button disabled={mutating} type="submit">
          {draft.id ? "Update Meter" : "Create Meter"}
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

interface TelemetryListProps {
  items: Batch3CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch3CrudRecord) => void;
  onDelete: (record: Batch3CrudRecord) => void;
}

function TelemetryList(props: TelemetryListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading telemetry metering policies...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No telemetry metering policies configured yet.</p>;
  }
  return (
    <ul aria-label="Telemetry Metering Policies" className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong>{" "}
            <span>
              ({record.status}, v{record.version})
            </span>
            <p>
              Scope: {String(record.config.meterScope ?? "api.requests")} | Flush:{" "}
              {String(record.config.flushIntervalMs ?? 5000)}ms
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

function R07TelemetryCrudPanel(props: R07TelemetryCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useR07TelemetryCrud(props.auth);

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F11 Telemetry Metering"
      className="alcalen-crud-panel"
      data-endpoint={R07_TELEMETRY_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F11: R07 Telemetry Metering"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Telemetry pipeline healthy
        </p>
      )}
      <TelemetryForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <TelemetryList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { R07_TELEMETRY_ENDPOINT, R07TelemetryCrudPanel };
export type { R07TelemetryCrudPanelProps };
