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

const CI_QUALITY_SUITE_ENDPOINT = BATCH3_ENDPOINTS.f15;

interface CiQualitySuiteCrudPanelProps {
  auth: Batch3AuthConfig;
}

interface CiQualitySuiteDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  targetPipeline: string;
  minCoveragePct: string;
  failFastMode: string;
}

const EMPTY_DRAFT: CiQualitySuiteDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  targetPipeline: "pr-merge-gate",
  minCoveragePct: "85",
  failFastMode: "enabled",
};

function draftFromRecord(record: Batch3CrudRecord): CiQualitySuiteDraft {
  const targetPipeline =
    typeof record.config.targetPipeline === "string"
      ? record.config.targetPipeline
      : EMPTY_DRAFT.targetPipeline;
  const minCoveragePct =
    typeof record.config.minCoveragePct === "number"
      ? String(record.config.minCoveragePct)
      : EMPTY_DRAFT.minCoveragePct;
  const failFastMode =
    typeof record.config.failFastMode === "string" ? record.config.failFastMode : EMPTY_DRAFT.failFastMode;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    targetPipeline,
    minCoveragePct,
    failFastMode,
  };
}

function useCiQualitySuiteCrud(auth: Batch3AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch3CrudState, INITIAL_BATCH3_CRUD_STATE);
  const [draft, setDraft] = useState<CiQualitySuiteDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch3CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f15");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load CI quality suites.";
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
        targetPipeline: draft.targetPipeline.trim() || "pr-merge-gate",
        minCoveragePct: Number(draft.minCoveragePct) || 85,
        failFastMode: draft.failFastMode,
      };
      try {
        const record = draft.id
          ? await client.update("f15", {
              id: draft.id,
              name: draft.name.trim(),
              status: draft.status,
              config,
              expectedVersion: draft.expectedVersion ?? undefined,
            })
          : await client.create("f15", {
              name: draft.name.trim(),
              status: draft.status,
              config,
            });
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to save CI quality suite.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch3CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f15", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to delete CI quality suite.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface CiQualitySuiteFormProps {
  draft: CiQualitySuiteDraft;
  mutating: boolean;
  onChange: (next: CiQualitySuiteDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function CiQualitySuiteForm(props: CiQualitySuiteFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  return (
    <form aria-label="CI Quality Suite Policy Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Suite Name
        <input
          aria-label="Quality Suite Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Batch 3 Production Release Gate"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Target Pipeline
        <input
          aria-label="Target CI Pipeline"
          onChange={(event) => onChange({ ...draft, targetPipeline: event.target.value })}
          type="text"
          value={draft.targetPipeline}
        />
      </label>
      <label>
        Min Coverage (%)
        <input
          aria-label="Minimum Coverage Percentage"
          max="100"
          min="0"
          onChange={(event) => onChange({ ...draft, minCoveragePct: event.target.value })}
          type="number"
          value={draft.minCoveragePct}
        />
      </label>
      <label>
        Fail-Fast Mode
        <select
          aria-label="Fail-Fast Mode"
          onChange={(event) => onChange({ ...draft, failFastMode: event.target.value })}
          value={draft.failFastMode}>
          <option value="enabled">Enabled</option>
          <option value="advisory">Advisory</option>
        </select>
      </label>
      <label>
        Status
        <select
          aria-label="Quality Suite Status"
          onChange={(event) => onChange({ ...draft, status: event.target.value })}
          value={draft.status}>
          <option value="active">Active</option>
          <option value="paused">Paused</option>
          <option value="draft">Draft</option>
        </select>
      </label>
      <div className="alcalen-form-actions">
        <button disabled={mutating} type="submit">
          {draft.id ? "Update Suite" : "Create Suite"}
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

interface CiQualitySuiteListProps {
  items: Batch3CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch3CrudRecord) => void;
  onDelete: (record: Batch3CrudRecord) => void;
}

function CiQualitySuiteList(props: CiQualitySuiteListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading CI quality suites...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No CI quality suites configured yet.</p>;
  }
  return (
    <ul aria-label="CI Quality Suites" className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong>{" "}
            <span>
              ({record.status}, v{record.version})
            </span>
            <p>
              Pipeline: {String(record.config.targetPipeline ?? "pr-merge-gate")} | Min Coverage:{" "}
              {String(record.config.minCoveragePct ?? 85)}%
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

function CiQualitySuiteCrudPanel(props: CiQualitySuiteCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useCiQualitySuiteCrud(
    props.auth
  );

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F15 Automated CI Quality Suite"
      className="alcalen-crud-panel"
      data-endpoint={CI_QUALITY_SUITE_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F15: Automated CI Quality Suite"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          CI quality gate suite healthy
        </p>
      )}
      <CiQualitySuiteForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <CiQualitySuiteList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { CI_QUALITY_SUITE_ENDPOINT, CiQualitySuiteCrudPanel };
export type { CiQualitySuiteCrudPanelProps };
