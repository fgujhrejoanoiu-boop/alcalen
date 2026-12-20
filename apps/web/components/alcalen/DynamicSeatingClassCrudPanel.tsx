"use client";

import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import type { Batch15AuthConfig, Batch15CrudRecord } from "./AlcalenBatch15CrudClient";
import {
  BATCH15_ENDPOINTS,
  createBatch15CrudClient,
  INITIAL_BATCH15_CRUD_STATE,
  reduceBatch15CrudState,
} from "./AlcalenBatch15CrudClient";
import { AlcalenPanelChrome } from "./AlcalenPanelChrome";

const DYNAMIC_SEATING_CLASS_ENDPOINT = BATCH15_ENDPOINTS.f72;

interface DynamicSeatingClassCrudPanelProps {
  auth: Batch15AuthConfig;
}

interface DynamicSeatingClassDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  seatCapacity: number;
  waitlistPolicy: string;
  autoPromoteWaitlist: boolean;
}

const EMPTY_DRAFT: DynamicSeatingClassDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  seatCapacity: 25,
  waitlistPolicy: "fifo",
  autoPromoteWaitlist: true,
};

function draftFromRecord(record: Batch15CrudRecord): DynamicSeatingClassDraft {
  const seatCapacity =
    typeof record.config.seatCapacity === "number" && Number.isFinite(record.config.seatCapacity)
      ? record.config.seatCapacity
      : EMPTY_DRAFT.seatCapacity;
  const waitlistPolicy =
    typeof record.config.waitlistPolicy === "string"
      ? record.config.waitlistPolicy
      : EMPTY_DRAFT.waitlistPolicy;
  const autoPromoteWaitlist =
    typeof record.config.autoPromoteWaitlist === "boolean"
      ? record.config.autoPromoteWaitlist
      : EMPTY_DRAFT.autoPromoteWaitlist;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    seatCapacity,
    waitlistPolicy,
    autoPromoteWaitlist,
  };
}

function buildDynamicSeatingClassConfig(draft: DynamicSeatingClassDraft): Record<string, unknown> {
  return {
    seatCapacity: Math.max(1, Math.round(draft.seatCapacity)),
    waitlistPolicy: draft.waitlistPolicy.trim() || "fifo",
    autoPromoteWaitlist: draft.autoPromoteWaitlist,
  };
}

function useDynamicSeatingClassCrud(auth: Batch15AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch15CrudState, INITIAL_BATCH15_CRUD_STATE);
  const [draft, setDraft] = useState<DynamicSeatingClassDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch15CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f72");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to load dynamic seating class configurations.";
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
      const config = buildDynamicSeatingClassConfig(draft);
      try {
        let record: Batch15CrudRecord;
        if (draft.id) {
          record = await client.update("f72", {
            id: draft.id,
            name: draft.name.trim(),
            status: draft.status,
            config,
            expectedVersion: draft.expectedVersion ?? undefined,
          });
        } else {
          record = await client.create("f72", {
            name: draft.name.trim(),
            status: draft.status,
            config,
          });
        }
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to save dynamic seating class configuration.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch15CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f72", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to delete dynamic seating class configuration.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface DynamicSeatingClassFormProps {
  draft: DynamicSeatingClassDraft;
  mutating: boolean;
  onChange: (next: DynamicSeatingClassDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function DynamicSeatingClassForm(props: DynamicSeatingClassFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  const submitLabel = draft.id ? "Update Seating Class" : "Create Seating Class";
  return (
    <form aria-label="Dynamic Seating Class Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Class Name
        <input
          aria-label="Seating Class Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Enterprise Onboarding Cohort"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Seat Capacity
        <input
          aria-label="Seat Capacity"
          min={1}
          onChange={(event) => onChange({ ...draft, seatCapacity: Number(event.target.value) || 1 })}
          type="number"
          value={draft.seatCapacity}
        />
      </label>
      <label>
        Waitlist Policy
        <select
          aria-label="Waitlist Policy"
          onChange={(event) => onChange({ ...draft, waitlistPolicy: event.target.value })}
          value={draft.waitlistPolicy}>
          <option value="fifo">FIFO</option>
          <option value="priority">Priority Score</option>
          <option value="auto_expand">Auto-Expand Capacity</option>
        </select>
      </label>
      <label>
        <input
          aria-label="Auto Promote Waitlist"
          checked={draft.autoPromoteWaitlist}
          onChange={(event) => onChange({ ...draft, autoPromoteWaitlist: event.target.checked })}
          type="checkbox"
        />
        Auto Promote Waitlist
      </label>
      <label>
        Status
        <select
          aria-label="Seating Class Status"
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

interface DynamicSeatingClassListProps {
  items: Batch15CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch15CrudRecord) => void;
  onDelete: (record: Batch15CrudRecord) => void;
}

function DynamicSeatingClassList(props: DynamicSeatingClassListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading dynamic seating class configurations...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No dynamic seating class configurations found yet.</p>;
  }
  return (
    <ul aria-label="Dynamic Seating Class Configurations" className="alcalen-record-list">
      {props.items.map((record) => {
        const promoteLabel = record.config.autoPromoteWaitlist === false ? "Manual" : "Auto";
        return (
          <li className="alcalen-record-row" key={record.id}>
            <div>
              <strong>{record.name}</strong>{" "}
              <span>
                ({record.status}, v{record.version})
              </span>
              <p>
                Capacity: {String(record.config.seatCapacity ?? 25)} | Waitlist:{" "}
                {String(record.config.waitlistPolicy ?? "fifo")} | Promotion: {promoteLabel}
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

function DynamicSeatingClassCrudPanel(props: DynamicSeatingClassCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useDynamicSeatingClassCrud(
    props.auth
  );

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R19-F72 Dynamic Seating Class"
      className="alcalen-crud-panel"
      data-endpoint={DYNAMIC_SEATING_CLASS_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R19-F72: Dynamic Seating Class"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Dynamic seating class healthy
        </p>
      )}
      <DynamicSeatingClassForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <DynamicSeatingClassList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { DYNAMIC_SEATING_CLASS_ENDPOINT, DynamicSeatingClassCrudPanel };
export type { DynamicSeatingClassCrudPanelProps };
