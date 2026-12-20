"use client";

import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useReducer, useState } from "react";
import type { AlcalenCrudRecord } from "./AlcalenBatch2CrudClient";
import {
  deleteCrudRecord,
  fetchCrudList,
  INITIAL_CRUD_STATE,
  mutateCrudRecord,
  reduceCrudState,
} from "./AlcalenBatch2CrudClient";
import { AlcalenPanelChrome } from "./AlcalenPanelChrome";

const R38_AI_ROUTER_ENDPOINT = "/api/v2/alcalen/r38-unified-ai-router-dlp-guardrails";

interface R38AiRouterCrudPanelProps {
  authToken?: string;
}

interface AiRouterDraft {
  id: string | null;
  name: string;
  status: string;
  modelRoute: string;
  dlpMode: string;
  maxTokens: string;
}

const EMPTY_DRAFT: AiRouterDraft = {
  id: null,
  name: "",
  status: "active",
  modelRoute: "gemini-2.5-flash",
  dlpMode: "redact",
  maxTokens: "4096",
};

function draftFromRecord(record: AlcalenCrudRecord): AiRouterDraft {
  const modelRoute =
    typeof record.config.modelRoute === "string" ? record.config.modelRoute : EMPTY_DRAFT.modelRoute;
  const dlpMode = typeof record.config.dlpMode === "string" ? record.config.dlpMode : EMPTY_DRAFT.dlpMode;
  const maxTokens =
    typeof record.config.maxTokens === "number" ? String(record.config.maxTokens) : EMPTY_DRAFT.maxTokens;
  return {
    id: record.id,
    name: record.name,
    status: record.status,
    modelRoute,
    dlpMode,
    maxTokens,
  };
}

function useR38AiRouterCrud(authToken?: string) {
  const [state, dispatch] = useReducer(reduceCrudState, INITIAL_CRUD_STATE);
  const [draft, setDraft] = useState<AiRouterDraft>(EMPTY_DRAFT);

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await fetchCrudList(R38_AI_ROUTER_ENDPOINT, authToken);
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load AI router guardrails.";
      dispatch({ type: "LOAD_ERROR", message });
    }
  }, [authToken]);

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
      try {
        const record = await mutateCrudRecord(
          R38_AI_ROUTER_ENDPOINT,
          {
            id: draft.id ?? undefined,
            name: draft.name.trim(),
            status: draft.status,
            config: {
              modelRoute: draft.modelRoute,
              dlpMode: draft.dlpMode,
              maxTokens: Number(draft.maxTokens) || 4096,
            },
          },
          authToken
        );
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to save AI router guardrail.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [authToken, draft]
  );

  const handleDelete = useCallback(
    async (id: string) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await deleteCrudRecord(R38_AI_ROUTER_ENDPOINT, id, authToken);
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id });
        if (draft.id === id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to delete AI router guardrail.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [authToken, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface AiRouterFormProps {
  draft: AiRouterDraft;
  mutating: boolean;
  onChange: (next: AiRouterDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function AiRouterForm(props: AiRouterFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  return (
    <form className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Guardrail Route Name
        <input
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="PII Redaction Primary Route"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Model Route
        <select
          onChange={(event) => onChange({ ...draft, modelRoute: event.target.value })}
          value={draft.modelRoute}>
          <option value="gemini-2.5-flash">Gemini 2.5 Flash</option>
          <option value="gemini-2.5-pro">Gemini 2.5 Pro</option>
          <option value="claude-3-7-sonnet">Claude 3.7 Sonnet</option>
        </select>
      </label>
      <label>
        DLP Guardrail Mode
        <select
          onChange={(event) => onChange({ ...draft, dlpMode: event.target.value })}
          value={draft.dlpMode}>
          <option value="redact">Redact Sensitive Data</option>
          <option value="block">Block Request</option>
          <option value="audit">Audit Only</option>
        </select>
      </label>
      <label>
        Max Tokens
        <input
          max="32768"
          min="128"
          onChange={(event) => onChange({ ...draft, maxTokens: event.target.value })}
          step="128"
          type="number"
          value={draft.maxTokens}
        />
      </label>
      <label>
        Status
        <select onChange={(event) => onChange({ ...draft, status: event.target.value })} value={draft.status}>
          <option value="active">Active</option>
          <option value="paused">Paused</option>
          <option value="draft">Draft</option>
        </select>
      </label>
      <div className="alcalen-form-actions">
        <button disabled={mutating} type="submit">
          {draft.id ? "Update Guardrail" : "Create Guardrail"}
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

interface AiRouterListProps {
  items: AlcalenCrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: AlcalenCrudRecord) => void;
  onDelete: (id: string) => void;
}

function AiRouterList(props: AiRouterListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p>Loading AI router DLP guardrails...</p>;
  }
  if (props.items.length === 0) {
    return <p>No AI router DLP guardrails configured yet.</p>;
  }
  return (
    <ul className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong> <span>({record.status})</span>
            <p>
              {String(record.config.modelRoute ?? "gemini-2.5-flash")} · DLP:{" "}
              {String(record.config.dlpMode ?? "redact")} · Max: {String(record.config.maxTokens ?? 4096)}
            </p>
          </div>
          <div className="alcalen-row-actions">
            <button disabled={props.mutating} onClick={() => props.onEdit(record)} type="button">
              Edit
            </button>
            <button disabled={props.mutating} onClick={() => props.onDelete(record.id)} type="button">
              Delete
            </button>
          </div>
        </li>
      ))}
    </ul>
  );
}

function R38AiRouterCrudPanel(props: R38AiRouterCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useR38AiRouterCrud(
    props.authToken
  );

  return (
    <section className="alcalen-crud-panel" data-endpoint={R38_AI_ROUTER_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F10: Unified AI Router & DLP Guardrails"
      />
      <AiRouterForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <AiRouterList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(id) => void handleDelete(id)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { R38_AI_ROUTER_ENDPOINT, R38AiRouterCrudPanel };
export type { R38AiRouterCrudPanelProps };
