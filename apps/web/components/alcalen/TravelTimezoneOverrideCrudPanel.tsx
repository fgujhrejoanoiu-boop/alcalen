"use client";

import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import type { Batch13AuthConfig, Batch13CrudRecord } from "./AlcalenBatch13CrudClient";
import {
  BATCH13_ENDPOINTS,
  createBatch13CrudClient,
  INITIAL_BATCH13_CRUD_STATE,
  reduceBatch13CrudState,
} from "./AlcalenBatch13CrudClient";
import { AlcalenPanelChrome } from "./AlcalenPanelChrome";

const TRAVEL_TIMEZONE_OVERRIDE_ENDPOINT = BATCH13_ENDPOINTS.f61;

interface TravelTimezoneOverrideCrudPanelProps {
  auth: Batch13AuthConfig;
}

interface TravelTimezoneOverrideDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  targetTimezone: string;
  overrideMode: string;
  autoRevertOnReturn: boolean;
}

const EMPTY_DRAFT: TravelTimezoneOverrideDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  targetTimezone: "Asia/Tokyo",
  overrideMode: "strict_iana",
  autoRevertOnReturn: true,
};

function draftFromRecord(record: Batch13CrudRecord): TravelTimezoneOverrideDraft {
  const targetTimezone =
    typeof record.config.targetTimezone === "string"
      ? record.config.targetTimezone
      : EMPTY_DRAFT.targetTimezone;
  const overrideMode =
    typeof record.config.overrideMode === "string" ? record.config.overrideMode : EMPTY_DRAFT.overrideMode;
  const autoRevertOnReturn =
    typeof record.config.autoRevertOnReturn === "boolean"
      ? record.config.autoRevertOnReturn
      : EMPTY_DRAFT.autoRevertOnReturn;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    targetTimezone,
    overrideMode,
    autoRevertOnReturn,
  };
}

function buildTravelTimezoneOverrideConfig(draft: TravelTimezoneOverrideDraft): Record<string, unknown> {
  return {
    targetTimezone: draft.targetTimezone.trim() || "Asia/Tokyo",
    overrideMode: draft.overrideMode.trim() || "strict_iana",
    autoRevertOnReturn: draft.autoRevertOnReturn,
  };
}

function useTravelTimezoneOverrideCrud(auth: Batch13AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch13CrudState, INITIAL_BATCH13_CRUD_STATE);
  const [draft, setDraft] = useState<TravelTimezoneOverrideDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch13CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f61");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to load travel timezone override policies.";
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
      const config = buildTravelTimezoneOverrideConfig(draft);
      try {
        let record: Batch13CrudRecord;
        if (draft.id) {
          record = await client.update("f61", {
            id: draft.id,
            name: draft.name.trim(),
            status: draft.status,
            config,
            expectedVersion: draft.expectedVersion ?? undefined,
          });
        } else {
          record = await client.create("f61", {
            name: draft.name.trim(),
            status: draft.status,
            config,
          });
        }
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to save travel timezone override policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch13CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f61", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to delete travel timezone override policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface TravelTimezoneOverrideFormProps {
  draft: TravelTimezoneOverrideDraft;
  mutating: boolean;
  onChange: (next: TravelTimezoneOverrideDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function TravelTimezoneOverrideForm(props: TravelTimezoneOverrideFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  const submitLabel = draft.id ? "Update Timezone Override" : "Create Timezone Override";
  return (
    <form aria-label="Travel Timezone Override Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Override Name
        <input
          aria-label="Override Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="APAC Conference Travel Lock"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Target Timezone
        <input
          aria-label="Target Timezone"
          onChange={(event) => onChange({ ...draft, targetTimezone: event.target.value })}
          placeholder="Asia/Tokyo"
          type="text"
          value={draft.targetTimezone}
        />
      </label>
      <label>
        Override Mode
        <select
          aria-label="Override Mode"
          onChange={(event) => onChange({ ...draft, overrideMode: event.target.value })}
          value={draft.overrideMode}>
          <option value="strict_iana">Strict IANA</option>
          <option value="auto_detect">Auto Detect</option>
          <option value="manual_lock">Manual Lock</option>
        </select>
      </label>
      <label>
        <input
          aria-label="Auto Revert On Return"
          checked={draft.autoRevertOnReturn}
          onChange={(event) => onChange({ ...draft, autoRevertOnReturn: event.target.checked })}
          type="checkbox"
        />
        Auto Revert On Return
      </label>
      <label>
        Status
        <select
          aria-label="Timezone Override Status"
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

interface TravelTimezoneOverrideListProps {
  items: Batch13CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch13CrudRecord) => void;
  onDelete: (record: Batch13CrudRecord) => void;
}

function TravelTimezoneOverrideList(props: TravelTimezoneOverrideListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading travel timezone override policies...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No travel timezone override policies configured yet.</p>;
  }
  return (
    <ul aria-label="Travel Timezone Override Policies" className="alcalen-record-list">
      {props.items.map((record) => {
        const revertLabel = record.config.autoRevertOnReturn === false ? "Manual" : "Auto";
        return (
          <li className="alcalen-record-row" key={record.id}>
            <div>
              <strong>{record.name}</strong>{" "}
              <span>
                ({record.status}, v{record.version})
              </span>
              <p>
                TZ: {String(record.config.targetTimezone ?? "Asia/Tokyo")} | Mode:{" "}
                {String(record.config.overrideMode ?? "strict_iana")} | Revert: {revertLabel}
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

function TravelTimezoneOverrideCrudPanel(props: TravelTimezoneOverrideCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useTravelTimezoneOverrideCrud(
    props.auth
  );

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F61 Travel Timezone Override"
      className="alcalen-crud-panel"
      data-endpoint={TRAVEL_TIMEZONE_OVERRIDE_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F61: Travel Timezone Override"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Travel timezone override healthy
        </p>
      )}
      <TravelTimezoneOverrideForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <TravelTimezoneOverrideList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { TRAVEL_TIMEZONE_OVERRIDE_ENDPOINT, TravelTimezoneOverrideCrudPanel };
export type { TravelTimezoneOverrideCrudPanelProps };
