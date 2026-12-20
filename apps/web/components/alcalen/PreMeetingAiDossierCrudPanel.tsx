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

const PRE_MEETING_AI_DOSSIER_ENDPOINT = BATCH13_ENDPOINTS.f64;

interface PreMeetingAiDossierCrudPanelProps {
  auth: Batch13AuthConfig;
}

interface PreMeetingAiDossierDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  leadTimeMinutes: number;
  redactionLevel: string;
  includeCrmContext: boolean;
}

const EMPTY_DRAFT: PreMeetingAiDossierDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  leadTimeMinutes: 30,
  redactionLevel: "strict_pii",
  includeCrmContext: true,
};

function draftFromRecord(record: Batch13CrudRecord): PreMeetingAiDossierDraft {
  const leadTimeMinutes =
    typeof record.config.leadTimeMinutes === "number" && Number.isFinite(record.config.leadTimeMinutes)
      ? record.config.leadTimeMinutes
      : EMPTY_DRAFT.leadTimeMinutes;
  const redactionLevel =
    typeof record.config.redactionLevel === "string"
      ? record.config.redactionLevel
      : EMPTY_DRAFT.redactionLevel;
  const includeCrmContext =
    typeof record.config.includeCrmContext === "boolean"
      ? record.config.includeCrmContext
      : EMPTY_DRAFT.includeCrmContext;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    leadTimeMinutes,
    redactionLevel,
    includeCrmContext,
  };
}

function buildPreMeetingAiDossierConfig(draft: PreMeetingAiDossierDraft): Record<string, unknown> {
  const boundedLeadTime = Math.max(
    5,
    Math.min(1440, Number.isFinite(draft.leadTimeMinutes) ? draft.leadTimeMinutes : 30)
  );
  return {
    leadTimeMinutes: boundedLeadTime,
    redactionLevel: draft.redactionLevel.trim() || "strict_pii",
    includeCrmContext: draft.includeCrmContext,
  };
}

function usePreMeetingAiDossierCrud(auth: Batch13AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch13CrudState, INITIAL_BATCH13_CRUD_STATE);
  const [draft, setDraft] = useState<PreMeetingAiDossierDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch13CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f64");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load AI dossier brief policies.";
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
      const config = buildPreMeetingAiDossierConfig(draft);
      try {
        let record: Batch13CrudRecord;
        if (draft.id) {
          record = await client.update("f64", {
            id: draft.id,
            name: draft.name.trim(),
            status: draft.status,
            config,
            expectedVersion: draft.expectedVersion ?? undefined,
          });
        } else {
          record = await client.create("f64", {
            name: draft.name.trim(),
            status: draft.status,
            config,
          });
        }
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to save AI dossier brief policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch13CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f64", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to delete AI dossier brief policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface PreMeetingAiDossierFormProps {
  draft: PreMeetingAiDossierDraft;
  mutating: boolean;
  onChange: (next: PreMeetingAiDossierDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function PreMeetingAiDossierForm(props: PreMeetingAiDossierFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  const submitLabel = draft.id ? "Update AI Dossier Policy" : "Create AI Dossier Policy";
  return (
    <form aria-label="Pre-Meeting AI Dossier Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Dossier Policy Name
        <input
          aria-label="Dossier Policy Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Enterprise Account Executive Brief"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Lead Time Minutes
        <input
          aria-label="Lead Time Minutes"
          max={1440}
          min={5}
          onChange={(event) => onChange({ ...draft, leadTimeMinutes: Number(event.target.value) })}
          type="number"
          value={draft.leadTimeMinutes}
        />
      </label>
      <label>
        Redaction Level
        <select
          aria-label="Redaction Level"
          onChange={(event) => onChange({ ...draft, redactionLevel: event.target.value })}
          value={draft.redactionLevel}>
          <option value="strict_pii">Strict PII</option>
          <option value="balanced">Balanced</option>
          <option value="none">None</option>
        </select>
      </label>
      <label>
        <input
          aria-label="Include CRM Context"
          checked={draft.includeCrmContext}
          onChange={(event) => onChange({ ...draft, includeCrmContext: event.target.checked })}
          type="checkbox"
        />
        Include CRM Context
      </label>
      <label>
        Status
        <select
          aria-label="AI Dossier Policy Status"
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

interface PreMeetingAiDossierListProps {
  items: Batch13CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch13CrudRecord) => void;
  onDelete: (record: Batch13CrudRecord) => void;
}

function PreMeetingAiDossierList(props: PreMeetingAiDossierListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading AI dossier brief policies...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No AI dossier brief policies configured yet.</p>;
  }
  return (
    <ul aria-label="Pre-Meeting AI Dossier Policies" className="alcalen-record-list">
      {props.items.map((record) => {
        const crmLabel = record.config.includeCrmContext === false ? "Excluded" : "Included";
        return (
          <li className="alcalen-record-row" key={record.id}>
            <div>
              <strong>{record.name}</strong>{" "}
              <span>
                ({record.status}, v{record.version})
              </span>
              <p>
                Lead: {String(record.config.leadTimeMinutes ?? 30)}m | Redaction:{" "}
                {String(record.config.redactionLevel ?? "strict_pii")} | CRM: {crmLabel}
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

function PreMeetingAiDossierCrudPanel(props: PreMeetingAiDossierCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = usePreMeetingAiDossierCrud(
    props.auth
  );

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F64 Pre-Meeting AI Dossier Brief"
      className="alcalen-crud-panel"
      data-endpoint={PRE_MEETING_AI_DOSSIER_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F64: Pre-Meeting AI Dossier Brief"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          AI dossier brief healthy
        </p>
      )}
      <PreMeetingAiDossierForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <PreMeetingAiDossierList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { PRE_MEETING_AI_DOSSIER_ENDPOINT, PreMeetingAiDossierCrudPanel };
export type { PreMeetingAiDossierCrudPanelProps };
