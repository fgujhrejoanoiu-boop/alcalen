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

const RESOURCE_BOOKING_ENDPOINT = BATCH10_ENDPOINTS.f47;

interface ResourceBookingCrudPanelProps {
  auth: Batch10AuthConfig;
}

interface ResourceBookingDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  resourceType: string;
  capacity: string;
  bufferMinutes: string;
}

const EMPTY_DRAFT: ResourceBookingDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  resourceType: "room",
  capacity: "8",
  bufferMinutes: "15",
};

function draftFromRecord(record: Batch10CrudRecord): ResourceBookingDraft {
  const resourceType =
    typeof record.config.resourceType === "string" ? record.config.resourceType : EMPTY_DRAFT.resourceType;
  const capacity =
    typeof record.config.capacity === "number" || typeof record.config.capacity === "string"
      ? String(record.config.capacity)
      : EMPTY_DRAFT.capacity;
  const bufferMinutes =
    typeof record.config.bufferMinutes === "number" || typeof record.config.bufferMinutes === "string"
      ? String(record.config.bufferMinutes)
      : EMPTY_DRAFT.bufferMinutes;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    resourceType,
    capacity,
    bufferMinutes,
  };
}

function buildResourceBookingConfig(draft: ResourceBookingDraft): Record<string, unknown> {
  const parsedCapacity = Number(draft.capacity);
  const parsedBuffer = Number(draft.bufferMinutes);
  const capacity = Number.isFinite(parsedCapacity) && parsedCapacity > 0 ? parsedCapacity : 8;
  const bufferMinutes = Number.isFinite(parsedBuffer) && parsedBuffer >= 0 ? parsedBuffer : 15;
  return {
    resourceType: draft.resourceType.trim() || "room",
    capacity,
    bufferMinutes,
  };
}

function useResourceBookingCrud(auth: Batch10AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch10CrudState, INITIAL_BATCH10_CRUD_STATE);
  const [draft, setDraft] = useState<ResourceBookingDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch10CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f47");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load bookable resources.";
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
      const config = buildResourceBookingConfig(draft);
      try {
        const record = draft.id
          ? await client.update("f47", {
              id: draft.id,
              name: draft.name.trim(),
              status: draft.status,
              config,
              expectedVersion: draft.expectedVersion ?? undefined,
            })
          : await client.create("f47", { name: draft.name.trim(), status: draft.status, config });
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to save bookable resource.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch10CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f47", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to delete bookable resource.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface ResourceBookingFormProps {
  draft: ResourceBookingDraft;
  mutating: boolean;
  onChange: (next: ResourceBookingDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function ResourceBookingForm(props: ResourceBookingFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  return (
    <form aria-label="Resource Booking Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Resource Name
        <input
          aria-label="Resource Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Boardroom A - 4K AV"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Resource Type
        <select
          aria-label="Resource Type"
          onChange={(event) => onChange({ ...draft, resourceType: event.target.value })}
          value={draft.resourceType}>
          <option value="room">Room</option>
          <option value="equipment">Equipment</option>
          <option value="desk">Desk</option>
          <option value="studio">Studio</option>
        </select>
      </label>
      <label>
        Capacity
        <input
          aria-label="Capacity"
          onChange={(event) => onChange({ ...draft, capacity: event.target.value })}
          placeholder="8"
          type="text"
          value={draft.capacity}
        />
      </label>
      <label>
        Turnaround Buffer (Minutes)
        <input
          aria-label="Turnaround Buffer Minutes"
          onChange={(event) => onChange({ ...draft, bufferMinutes: event.target.value })}
          placeholder="15"
          type="text"
          value={draft.bufferMinutes}
        />
      </label>
      <label>
        Status
        <select
          aria-label="Resource Status"
          onChange={(event) => onChange({ ...draft, status: event.target.value })}
          value={draft.status}>
          <option value="active">Active</option>
          <option value="paused">Paused</option>
          <option value="draft">Draft</option>
        </select>
      </label>
      <div className="alcalen-form-actions">
        <button disabled={mutating} type="submit">
          {draft.id ? "Update Resource" : "Create Resource"}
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

interface ResourceBookingListProps {
  items: Batch10CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch10CrudRecord) => void;
  onDelete: (record: Batch10CrudRecord) => void;
}

function ResourceBookingList(props: ResourceBookingListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading bookable resources...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No bookable resources configured yet.</p>;
  }
  return (
    <ul aria-label="Bookable Resources" className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong>{" "}
            <span>
              ({record.status}, v{record.version})
            </span>
            <p>
              Type: {String(record.config.resourceType ?? "room")} | Capacity:{" "}
              {String(record.config.capacity ?? 8)} | Buffer: {String(record.config.bufferMinutes ?? 15)}m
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

function ResourceBookingCrudPanel(props: ResourceBookingCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useResourceBookingCrud(
    props.auth
  );

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F47 Resource, Room & Equipment Booking"
      className="alcalen-crud-panel"
      data-endpoint={RESOURCE_BOOKING_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F47: Resource, Room & Equipment Booking"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Resource booking engine healthy
        </p>
      )}
      <ResourceBookingForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <ResourceBookingList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { RESOURCE_BOOKING_ENDPOINT, ResourceBookingCrudPanel };
export type { ResourceBookingCrudPanelProps };
