"use client";

import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import type { Batch9AuthConfig, Batch9CrudRecord } from "./AlcalenBatch9CrudClient";
import {
  BATCH9_ENDPOINTS,
  createBatch9CrudClient,
  INITIAL_BATCH9_CRUD_STATE,
  reduceBatch9CrudState,
} from "./AlcalenBatch9CrudClient";
import { AlcalenPanelChrome } from "./AlcalenPanelChrome";

const INTERVIEW_LOOP_SOLVER_ENDPOINT = BATCH9_ENDPOINTS.f44;

interface InterviewLoopSolverCrudPanelProps {
  auth: Batch9AuthConfig;
}

interface InterviewLoopSolverDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  panelSize: string;
  maxGapMinutes: string;
  objectiveMode: string;
}

const EMPTY_DRAFT: InterviewLoopSolverDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  panelSize: "4",
  maxGapMinutes: "15",
  objectiveMode: "compact-same-day",
};

function draftFromRecord(record: Batch9CrudRecord): InterviewLoopSolverDraft {
  const panelSize =
    typeof record.config.panelSize === "number" || typeof record.config.panelSize === "string"
      ? String(record.config.panelSize)
      : EMPTY_DRAFT.panelSize;
  const maxGapMinutes =
    typeof record.config.maxGapMinutes === "number" || typeof record.config.maxGapMinutes === "string"
      ? String(record.config.maxGapMinutes)
      : EMPTY_DRAFT.maxGapMinutes;
  const objectiveMode =
    typeof record.config.objectiveMode === "string" ? record.config.objectiveMode : EMPTY_DRAFT.objectiveMode;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    panelSize,
    maxGapMinutes,
    objectiveMode,
  };
}

function buildInterviewLoopConfig(draft: InterviewLoopSolverDraft): Record<string, unknown> {
  const parsedPanelSize = Number(draft.panelSize);
  const parsedMaxGap = Number(draft.maxGapMinutes);
  const panelSize = Number.isFinite(parsedPanelSize) && parsedPanelSize > 0 ? parsedPanelSize : 4;
  const maxGapMinutes = Number.isFinite(parsedMaxGap) && parsedMaxGap >= 0 ? parsedMaxGap : 15;
  return {
    panelSize,
    maxGapMinutes,
    objectiveMode: draft.objectiveMode.trim() || "compact-same-day",
  };
}

function useInterviewLoopSolverCrud(auth: Batch9AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch9CrudState, INITIAL_BATCH9_CRUD_STATE);
  const [draft, setDraft] = useState<InterviewLoopSolverDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch9CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f44");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load interview loop templates.";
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
      const config = buildInterviewLoopConfig(draft);
      try {
        const record = draft.id
          ? await client.update("f44", {
              id: draft.id,
              name: draft.name.trim(),
              status: draft.status,
              config,
              expectedVersion: draft.expectedVersion ?? undefined,
            })
          : await client.create("f44", { name: draft.name.trim(), status: draft.status, config });
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to save interview loop template.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch9CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f44", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to delete interview loop template.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface InterviewLoopSolverFormProps {
  draft: InterviewLoopSolverDraft;
  mutating: boolean;
  onChange: (next: InterviewLoopSolverDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function InterviewLoopSolverForm(props: InterviewLoopSolverFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  return (
    <form aria-label="Interview Loop Solver Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Loop Name
        <input
          aria-label="Loop Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Staff Engineer Onsite Loop"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Panel Size
        <input
          aria-label="Panel Size"
          onChange={(event) => onChange({ ...draft, panelSize: event.target.value })}
          placeholder="4"
          type="text"
          value={draft.panelSize}
        />
      </label>
      <label>
        Max Gap (minutes)
        <input
          aria-label="Max Gap (minutes)"
          onChange={(event) => onChange({ ...draft, maxGapMinutes: event.target.value })}
          placeholder="15"
          type="text"
          value={draft.maxGapMinutes}
        />
      </label>
      <label>
        Objective Mode
        <select
          aria-label="Objective Mode"
          onChange={(event) => onChange({ ...draft, objectiveMode: event.target.value })}
          value={draft.objectiveMode}>
          <option value="compact-same-day">Compact Same-Day</option>
          <option value="load-balanced-interviewers">Load-Balanced Interviewers</option>
          <option value="candidate-timezone-first">Candidate Timezone First</option>
        </select>
      </label>
      <label>
        Status
        <select
          aria-label="Loop Status"
          onChange={(event) => onChange({ ...draft, status: event.target.value })}
          value={draft.status}>
          <option value="active">Active</option>
          <option value="paused">Paused</option>
          <option value="draft">Draft</option>
        </select>
      </label>
      <div className="alcalen-form-actions">
        <button disabled={mutating} type="submit">
          {draft.id ? "Update Loop" : "Create Loop"}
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

interface InterviewLoopSolverListProps {
  items: Batch9CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch9CrudRecord) => void;
  onDelete: (record: Batch9CrudRecord) => void;
}

function InterviewLoopSolverList(props: InterviewLoopSolverListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading interview loop templates...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No interview loop templates configured yet.</p>;
  }
  return (
    <ul aria-label="Interview Loop Templates" className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong>{" "}
            <span>
              ({record.status}, v{record.version})
            </span>
            <p>
              Panel: {String(record.config.panelSize ?? 4)} | Max Gap:{" "}
              {String(record.config.maxGapMinutes ?? 15)}m | Objective:{" "}
              {String(record.config.objectiveMode ?? "compact-same-day")}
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

function InterviewLoopSolverCrudPanel(props: InterviewLoopSolverCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useInterviewLoopSolverCrud(
    props.auth
  );

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F44 Interview Loop Solver"
      className="alcalen-crud-panel"
      data-endpoint={INTERVIEW_LOOP_SOLVER_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F44: Interview Loop Solver"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Interview loop constraint solver healthy
        </p>
      )}
      <InterviewLoopSolverForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <InterviewLoopSolverList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { INTERVIEW_LOOP_SOLVER_ENDPOINT, InterviewLoopSolverCrudPanel };
export type { InterviewLoopSolverCrudPanelProps };
