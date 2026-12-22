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

const R24_HYBRID_SEARCH_ENDPOINT = BATCH3_ENDPOINTS.f14;

interface R24HybridSearchCrudPanelProps {
  auth: Batch3AuthConfig;
}

interface HybridSearchDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  corpusNamespace: string;
  lexicalWeight: string;
  topKLimit: string;
}

const EMPTY_DRAFT: HybridSearchDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  corpusNamespace: "bookings",
  lexicalWeight: "0.45",
  topKLimit: "20",
};

function draftFromRecord(record: Batch3CrudRecord): HybridSearchDraft {
  const corpusNamespace =
    typeof record.config.corpusNamespace === "string"
      ? record.config.corpusNamespace
      : EMPTY_DRAFT.corpusNamespace;
  const lexicalWeight =
    typeof record.config.lexicalWeight === "number"
      ? String(record.config.lexicalWeight)
      : EMPTY_DRAFT.lexicalWeight;
  const topKLimit =
    typeof record.config.topKLimit === "number" ? String(record.config.topKLimit) : EMPTY_DRAFT.topKLimit;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    corpusNamespace,
    lexicalWeight,
    topKLimit,
  };
}

function useR24HybridSearchCrud(auth: Batch3AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch3CrudState, INITIAL_BATCH3_CRUD_STATE);
  const [draft, setDraft] = useState<HybridSearchDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch3CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f14");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load hybrid search profiles.";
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
        corpusNamespace: draft.corpusNamespace.trim() || "bookings",
        lexicalWeight: Number(draft.lexicalWeight) || 0.45,
        topKLimit: Number(draft.topKLimit) || 20,
      };
      try {
        const record = draft.id
          ? await client.update("f14", {
              id: draft.id,
              name: draft.name.trim(),
              status: draft.status,
              config,
              expectedVersion: draft.expectedVersion ?? undefined,
            })
          : await client.create("f14", {
              name: draft.name.trim(),
              status: draft.status,
              config,
            });
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to save hybrid search profile.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch3CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f14", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to delete hybrid search profile.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface HybridSearchFormProps {
  draft: HybridSearchDraft;
  mutating: boolean;
  onChange: (next: HybridSearchDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function HybridSearchForm(props: HybridSearchFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  return (
    <form aria-label="Hybrid Search Index Profile Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Profile Name
        <input
          aria-label="Search Profile Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Booking Notes Lexical-Vector Index"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Corpus Namespace
        <input
          aria-label="Corpus Namespace"
          onChange={(event) => onChange({ ...draft, corpusNamespace: event.target.value })}
          type="text"
          value={draft.corpusNamespace}
        />
      </label>
      <label>
        Lexical Weight (0-1)
        <input
          aria-label="Lexical Weight"
          max="1"
          min="0"
          onChange={(event) => onChange({ ...draft, lexicalWeight: event.target.value })}
          step="0.05"
          type="number"
          value={draft.lexicalWeight}
        />
      </label>
      <label>
        Top-K Limit
        <input
          aria-label="Top-K Result Limit"
          max="100"
          min="1"
          onChange={(event) => onChange({ ...draft, topKLimit: event.target.value })}
          type="number"
          value={draft.topKLimit}
        />
      </label>
      <label>
        Status
        <select
          aria-label="Search Profile Status"
          onChange={(event) => onChange({ ...draft, status: event.target.value })}
          value={draft.status}>
          <option value="active">Active</option>
          <option value="paused">Paused</option>
          <option value="draft">Draft</option>
        </select>
      </label>
      <div className="alcalen-form-actions">
        <button disabled={mutating} type="submit">
          {draft.id ? "Update Profile" : "Create Profile"}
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

interface HybridSearchListProps {
  items: Batch3CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch3CrudRecord) => void;
  onDelete: (record: Batch3CrudRecord) => void;
}

function HybridSearchList(props: HybridSearchListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading hybrid search profiles...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No hybrid search profiles configured yet.</p>;
  }
  return (
    <ul aria-label="Hybrid Search Profiles" className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong>{" "}
            <span>
              ({record.status}, v{record.version})
            </span>
            <p>
              Corpus: {String(record.config.corpusNamespace ?? "bookings")} | Lexical:{" "}
              {String(record.config.lexicalWeight ?? 0.45)} | Top-K: {String(record.config.topKLimit ?? 20)}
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

function R24HybridSearchCrudPanel(props: R24HybridSearchCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useR24HybridSearchCrud(
    props.auth
  );

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F14 Hybrid Lexical-Vector Search"
      className="alcalen-crud-panel"
      data-endpoint={R24_HYBRID_SEARCH_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F14: R24 Hybrid Lexical-Vector Search"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Hybrid search index healthy
        </p>
      )}
      <HybridSearchForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <HybridSearchList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { R24_HYBRID_SEARCH_ENDPOINT, R24HybridSearchCrudPanel };
export type { R24HybridSearchCrudPanelProps };
