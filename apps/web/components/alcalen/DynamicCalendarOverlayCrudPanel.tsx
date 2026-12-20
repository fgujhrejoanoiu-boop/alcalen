"use client";

import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import type { Batch11AuthConfig, Batch11CrudRecord } from "./AlcalenBatch11CrudClient";
import {
  BATCH11_ENDPOINTS,
  createBatch11CrudClient,
  INITIAL_BATCH11_CRUD_STATE,
  reduceBatch11CrudState,
} from "./AlcalenBatch11CrudClient";
import { AlcalenPanelChrome } from "./AlcalenPanelChrome";

const DYNAMIC_CALENDAR_OVERLAY_ENDPOINT = BATCH11_ENDPOINTS.f53;

interface DynamicCalendarOverlayCrudPanelProps {
  auth: Batch11AuthConfig;
}

interface DynamicCalendarOverlayDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  overlayMode: string;
  defaultView: string;
  maxOverlayCalendars: string;
}

const EMPTY_DRAFT: DynamicCalendarOverlayDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  overlayMode: "free-busy",
  defaultView: "week",
  maxOverlayCalendars: "3",
};

function draftFromRecord(record: Batch11CrudRecord): DynamicCalendarOverlayDraft {
  const overlayMode =
    typeof record.config.overlayMode === "string" ? record.config.overlayMode : EMPTY_DRAFT.overlayMode;
  const defaultView =
    typeof record.config.defaultView === "string" ? record.config.defaultView : EMPTY_DRAFT.defaultView;
  let maxOverlayCalendars = EMPTY_DRAFT.maxOverlayCalendars;
  if (
    typeof record.config.maxOverlayCalendars === "number" ||
    typeof record.config.maxOverlayCalendars === "string"
  ) {
    maxOverlayCalendars = String(record.config.maxOverlayCalendars);
  }
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    overlayMode,
    defaultView,
    maxOverlayCalendars,
  };
}

function buildDynamicCalendarOverlayConfig(draft: DynamicCalendarOverlayDraft): Record<string, unknown> {
  const parsedMax = Number(draft.maxOverlayCalendars);
  const maxOverlayCalendars = Number.isFinite(parsedMax) && parsedMax > 0 ? parsedMax : 3;
  return {
    overlayMode: draft.overlayMode.trim() || "free-busy",
    defaultView: draft.defaultView.trim() || "week",
    maxOverlayCalendars,
  };
}

function useDynamicCalendarOverlayCrud(auth: Batch11AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch11CrudState, INITIAL_BATCH11_CRUD_STATE);
  const [draft, setDraft] = useState<DynamicCalendarOverlayDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch11CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f53");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to load dynamic calendar overlay profiles.";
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
      const config = buildDynamicCalendarOverlayConfig(draft);
      try {
        let record: Batch11CrudRecord;
        if (draft.id) {
          record = await client.update("f53", {
            id: draft.id,
            name: draft.name.trim(),
            status: draft.status,
            config,
            expectedVersion: draft.expectedVersion ?? undefined,
          });
        } else {
          record = await client.create("f53", {
            name: draft.name.trim(),
            status: draft.status,
            config,
          });
        }
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to save dynamic calendar overlay profile.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch11CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f53", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to delete dynamic calendar overlay profile.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface DynamicCalendarOverlayFormProps {
  draft: DynamicCalendarOverlayDraft;
  mutating: boolean;
  onChange: (next: DynamicCalendarOverlayDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function DynamicCalendarOverlayForm(props: DynamicCalendarOverlayFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  const submitLabel = draft.id ? "Update Overlay Profile" : "Create Overlay Profile";
  return (
    <form aria-label="Dynamic Calendar Overlay Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Overlay Profile Name
        <input
          aria-label="Overlay Profile Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Candidate Self-Serve Overlay"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Overlay Visibility Mode
        <select
          aria-label="Overlay Visibility Mode"
          onChange={(event) => onChange({ ...draft, overlayMode: event.target.value })}
          value={draft.overlayMode}>
          <option value="free-busy">Free / Busy Only</option>
          <option value="titles-masked">Titles Masked</option>
          <option value="side-by-side">Side by Side</option>
        </select>
      </label>
      <label>
        Default View
        <select
          aria-label="Default View"
          onChange={(event) => onChange({ ...draft, defaultView: event.target.value })}
          value={draft.defaultView}>
          <option value="week">Week</option>
          <option value="work-week">Work Week</option>
          <option value="day">Day</option>
        </select>
      </label>
      <label>
        Max Overlay Calendars
        <input
          aria-label="Max Overlay Calendars"
          onChange={(event) => onChange({ ...draft, maxOverlayCalendars: event.target.value })}
          placeholder="3"
          type="text"
          value={draft.maxOverlayCalendars}
        />
      </label>
      <label>
        Status
        <select
          aria-label="Overlay Profile Status"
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

interface DynamicCalendarOverlayListProps {
  items: Batch11CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch11CrudRecord) => void;
  onDelete: (record: Batch11CrudRecord) => void;
}

function DynamicCalendarOverlayList(props: DynamicCalendarOverlayListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading dynamic calendar overlay profiles...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No dynamic calendar overlay profiles configured yet.</p>;
  }
  return (
    <ul aria-label="Dynamic Calendar Overlay Profiles" className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong>{" "}
            <span>
              ({record.status}, v{record.version})
            </span>
            <p>
              Mode: {String(record.config.overlayMode ?? "free-busy")} | View:{" "}
              {String(record.config.defaultView ?? "week")} | Max Calendars:{" "}
              {String(record.config.maxOverlayCalendars ?? 3)}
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

function DynamicCalendarOverlayCrudPanel(props: DynamicCalendarOverlayCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useDynamicCalendarOverlayCrud(
    props.auth
  );

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F53 Dynamic Calendar Overlay"
      className="alcalen-crud-panel"
      data-endpoint={DYNAMIC_CALENDAR_OVERLAY_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F53: Dynamic Calendar Overlay"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Dynamic calendar overlay healthy
        </p>
      )}
      <DynamicCalendarOverlayForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <DynamicCalendarOverlayList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { DYNAMIC_CALENDAR_OVERLAY_ENDPOINT, DynamicCalendarOverlayCrudPanel };
export type { DynamicCalendarOverlayCrudPanelProps };
