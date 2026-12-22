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

const AI_RESCHEDULER_ENDPOINT = "/api/v2/alcalen/ai-natural-language-rescheduler";

interface AiReschedulerCrudPanelProps {
  authToken?: string;
}

interface ReschedulerDraft {
  id: string | null;
  name: string;
  status: string;
  promptTemplate: string;
  timezone: string;
  confidenceThreshold: string;
}

const EMPTY_DRAFT: ReschedulerDraft = {
  id: null,
  name: "",
  status: "active",
  promptTemplate: "Move conflicting meetings to next open afternoon slot",
  timezone: "UTC",
  confidenceThreshold: "0.85",
};

function draftFromRecord(record: AlcalenCrudRecord): ReschedulerDraft {
  const promptTemplate =
    typeof record.config.promptTemplate === "string"
      ? record.config.promptTemplate
      : EMPTY_DRAFT.promptTemplate;
  const timezone = typeof record.config.timezone === "string" ? record.config.timezone : "UTC";
  const confidenceThreshold =
    typeof record.config.confidenceThreshold === "number"
      ? String(record.config.confidenceThreshold)
      : "0.85";
  return {
    id: record.id,
    name: record.name,
    status: record.status,
    promptTemplate,
    timezone,
    confidenceThreshold,
  };
}

function useAiReschedulerCrud(authToken?: string) {
  const [state, dispatch] = useReducer(reduceCrudState, INITIAL_CRUD_STATE);
  const [draft, setDraft] = useState<ReschedulerDraft>(EMPTY_DRAFT);

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await fetchCrudList(AI_RESCHEDULER_ENDPOINT, authToken);
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load rescheduler rules.";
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
          AI_RESCHEDULER_ENDPOINT,
          {
            id: draft.id ?? undefined,
            name: draft.name.trim(),
            status: draft.status,
            config: {
              promptTemplate: draft.promptTemplate.trim(),
              timezone: draft.timezone.trim() || "UTC",
              confidenceThreshold: Number(draft.confidenceThreshold) || 0.85,
            },
          },
          authToken
        );
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to save rescheduler rule.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [authToken, draft]
  );

  const handleDelete = useCallback(
    async (id: string) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await deleteCrudRecord(AI_RESCHEDULER_ENDPOINT, id, authToken);
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id });
        if (draft.id === id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to delete rescheduler rule.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [authToken, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface ReschedulerFormProps {
  draft: ReschedulerDraft;
  mutating: boolean;
  onChange: (next: ReschedulerDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function ReschedulerForm(props: ReschedulerFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  return (
    <form className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Rule Name
        <input
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Executive Conflict Auto-Shift"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Natural Language Policy
        <input
          onChange={(event) => onChange({ ...draft, promptTemplate: event.target.value })}
          type="text"
          value={draft.promptTemplate}
        />
      </label>
      <label>
        Timezone
        <input
          onChange={(event) => onChange({ ...draft, timezone: event.target.value })}
          type="text"
          value={draft.timezone}
        />
      </label>
      <label>
        Confidence Threshold
        <input
          max="1"
          min="0"
          onChange={(event) => onChange({ ...draft, confidenceThreshold: event.target.value })}
          step="0.05"
          type="number"
          value={draft.confidenceThreshold}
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
          {draft.id ? "Update Rule" : "Create Rule"}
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

interface ReschedulerListProps {
  items: AlcalenCrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: AlcalenCrudRecord) => void;
  onDelete: (id: string) => void;
}

function ReschedulerList(props: ReschedulerListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p>Loading AI rescheduler rules...</p>;
  }
  if (props.items.length === 0) {
    return <p>No AI rescheduler rules configured yet.</p>;
  }
  return (
    <ul className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong> <span>({record.status})</span>
            <p>{String(record.config.promptTemplate ?? "Default rescheduler policy")}</p>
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

function AiReschedulerCrudPanel(props: AiReschedulerCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useAiReschedulerCrud(
    props.authToken
  );

  return (
    <section className="alcalen-crud-panel" data-endpoint={AI_RESCHEDULER_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F06: AI Natural Language Rescheduler"
      />
      <ReschedulerForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <ReschedulerList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(id) => void handleDelete(id)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { AI_RESCHEDULER_ENDPOINT, AiReschedulerCrudPanel };
export type { AiReschedulerCrudPanelProps };
