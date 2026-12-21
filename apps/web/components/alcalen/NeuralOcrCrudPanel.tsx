"use client";

import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import type { Batch6AuthConfig, Batch6CrudRecord } from "./AlcalenBatch6CrudClient";
import {
  BATCH6_ENDPOINTS,
  createBatch6CrudClient,
  INITIAL_BATCH6_CRUD_STATE,
  reduceBatch6CrudState,
} from "./AlcalenBatch6CrudClient";
import { AlcalenPanelChrome } from "./AlcalenPanelChrome";

const NEURAL_OCR_ENDPOINT = BATCH6_ENDPOINTS.f30;

interface NeuralOcrCrudPanelProps {
  auth: Batch6AuthConfig;
}

interface NeuralOcrDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  engineTier: string;
  minConfidencePct: string;
  outputFormat: string;
}

const EMPTY_DRAFT: NeuralOcrDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  engineTier: "layout-aware",
  minConfidencePct: "85",
  outputFormat: "markdown",
};

function draftFromRecord(record: Batch6CrudRecord): NeuralOcrDraft {
  const engineTier =
    typeof record.config.engineTier === "string" ? record.config.engineTier : EMPTY_DRAFT.engineTier;
  const minConfidencePct =
    typeof record.config.minConfidencePct === "number"
      ? String(record.config.minConfidencePct)
      : EMPTY_DRAFT.minConfidencePct;
  const outputFormat =
    typeof record.config.outputFormat === "string" ? record.config.outputFormat : EMPTY_DRAFT.outputFormat;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    engineTier,
    minConfidencePct,
    outputFormat,
  };
}

function buildNeuralOcrConfig(draft: NeuralOcrDraft): Record<string, unknown> {
  const confidence = Number.parseInt(draft.minConfidencePct, 10);
  const clamped = Number.isFinite(confidence) && confidence >= 0 && confidence <= 100 ? confidence : 85;
  return {
    engineTier: draft.engineTier.trim() || "layout-aware",
    minConfidencePct: clamped,
    outputFormat: draft.outputFormat.trim() || "markdown",
  };
}

function useNeuralOcrCrud(auth: Batch6AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch6CrudState, INITIAL_BATCH6_CRUD_STATE);
  const [draft, setDraft] = useState<NeuralOcrDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch6CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f30");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load neural OCR profiles.";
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
      const config = buildNeuralOcrConfig(draft);
      try {
        const record = draft.id
          ? await client.update("f30", {
              id: draft.id,
              name: draft.name.trim(),
              status: draft.status,
              config,
              expectedVersion: draft.expectedVersion ?? undefined,
            })
          : await client.create("f30", { name: draft.name.trim(), status: draft.status, config });
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to save neural OCR profile.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch6CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f30", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to delete neural OCR profile.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface NeuralOcrFormProps {
  draft: NeuralOcrDraft;
  mutating: boolean;
  onChange: (next: NeuralOcrDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function NeuralOcrForm(props: NeuralOcrFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  return (
    <form aria-label="Neural OCR Profile Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Profile Name
        <input
          aria-label="Profile Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Invoice Layout Extractor"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Engine Tier
        <select
          aria-label="Engine Tier"
          onChange={(event) => onChange({ ...draft, engineTier: event.target.value })}
          value={draft.engineTier}>
          <option value="layout-aware">Layout Aware</option>
          <option value="fast-text">Fast Text</option>
          <option value="handwriting">Handwriting</option>
        </select>
      </label>
      <label>
        Minimum Confidence (%)
        <input
          aria-label="Minimum Confidence Percent"
          max="100"
          min="0"
          onChange={(event) => onChange({ ...draft, minConfidencePct: event.target.value })}
          type="number"
          value={draft.minConfidencePct}
        />
      </label>
      <label>
        Output Format
        <select
          aria-label="Output Format"
          onChange={(event) => onChange({ ...draft, outputFormat: event.target.value })}
          value={draft.outputFormat}>
          <option value="markdown">Markdown</option>
          <option value="json">JSON</option>
          <option value="plain-text">Plain Text</option>
        </select>
      </label>
      <label>
        Status
        <select
          aria-label="Profile Status"
          onChange={(event) => onChange({ ...draft, status: event.target.value })}
          value={draft.status}>
          <option value="active">Active</option>
          <option value="paused">Paused</option>
          <option value="draft">Draft</option>
        </select>
      </label>
      <div className="alcalen-form-actions">
        <button disabled={mutating} type="submit">
          {draft.id ? "Update OCR Profile" : "Create OCR Profile"}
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

interface NeuralOcrListProps {
  items: Batch6CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch6CrudRecord) => void;
  onDelete: (record: Batch6CrudRecord) => void;
}

function NeuralOcrList(props: NeuralOcrListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading neural OCR profiles...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No neural OCR profiles configured yet.</p>;
  }
  return (
    <ul aria-label="Neural OCR Profiles" className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong>{" "}
            <span>
              ({record.status}, v{record.version})
            </span>
            <p>
              Engine: {String(record.config.engineTier ?? "layout-aware")} | Min Conf:{" "}
              {String(record.config.minConfidencePct ?? 85)}% | Format:{" "}
              {String(record.config.outputFormat ?? "markdown")}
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

function NeuralOcrCrudPanel(props: NeuralOcrCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useNeuralOcrCrud(props.auth);

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F30 Neural OCR Document Extraction"
      className="alcalen-crud-panel"
      data-endpoint={NEURAL_OCR_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F30: Neural OCR Document Extraction"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Neural OCR control plane healthy
        </p>
      )}
      <NeuralOcrForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <NeuralOcrList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { NEURAL_OCR_ENDPOINT, NeuralOcrCrudPanel };
export type { NeuralOcrCrudPanelProps };
