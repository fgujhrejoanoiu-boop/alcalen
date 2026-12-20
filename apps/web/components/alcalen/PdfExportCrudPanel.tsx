"use client";

import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import type { Batch5AuthConfig, Batch5CrudRecord } from "./AlcalenBatch5CrudClient";
import {
  BATCH5_ENDPOINTS,
  createBatch5CrudClient,
  INITIAL_BATCH5_CRUD_STATE,
  reduceBatch5CrudState,
} from "./AlcalenBatch5CrudClient";
import { AlcalenPanelChrome } from "./AlcalenPanelChrome";

const PDF_EXPORT_ENDPOINT = BATCH5_ENDPOINTS.f24;

interface PdfExportCrudPanelProps {
  auth: Batch5AuthConfig;
}

interface PdfExportDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  templateFormat: string;
  pageSize: string;
  deterministicMode: string;
}

const EMPTY_DRAFT: PdfExportDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  templateFormat: "html-to-pdf",
  pageSize: "A4",
  deterministicMode: "strict-hash",
};

function draftFromRecord(record: Batch5CrudRecord): PdfExportDraft {
  const templateFormat =
    typeof record.config.templateFormat === "string"
      ? record.config.templateFormat
      : EMPTY_DRAFT.templateFormat;
  const pageSize = typeof record.config.pageSize === "string" ? record.config.pageSize : EMPTY_DRAFT.pageSize;
  const deterministicMode =
    typeof record.config.deterministicMode === "string"
      ? record.config.deterministicMode
      : EMPTY_DRAFT.deterministicMode;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    templateFormat,
    pageSize,
    deterministicMode,
  };
}

function buildPdfExportConfig(draft: PdfExportDraft): Record<string, unknown> {
  return {
    templateFormat: draft.templateFormat.trim() || "html-to-pdf",
    pageSize: draft.pageSize.trim() || "A4",
    deterministicMode: draft.deterministicMode.trim() || "strict-hash",
  };
}

function usePdfExportCrud(auth: Batch5AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch5CrudState, INITIAL_BATCH5_CRUD_STATE);
  const [draft, setDraft] = useState<PdfExportDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch5CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f24");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load PDF export profiles.";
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
      const config = buildPdfExportConfig(draft);
      try {
        const record = draft.id
          ? await client.update("f24", {
              id: draft.id,
              name: draft.name.trim(),
              status: draft.status,
              config,
              expectedVersion: draft.expectedVersion ?? undefined,
            })
          : await client.create("f24", { name: draft.name.trim(), status: draft.status, config });
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to save PDF export profile.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch5CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f24", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to delete PDF export profile.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface PdfExportFormProps {
  draft: PdfExportDraft;
  mutating: boolean;
  onChange: (next: PdfExportDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function PdfExportForm(props: PdfExportFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  return (
    <form aria-label="PDF Export Profile Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Profile Name
        <input
          aria-label="Profile Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Monthly Audit Statement PDF"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Template Format
        <select
          aria-label="Template Format"
          onChange={(event) => onChange({ ...draft, templateFormat: event.target.value })}
          value={draft.templateFormat}>
          <option value="html-to-pdf">HTML to PDF</option>
          <option value="typst">Typst Engine</option>
          <option value="pdf-a3">PDF/A-3 Archive</option>
        </select>
      </label>
      <label>
        Page Size
        <select
          aria-label="Page Size"
          onChange={(event) => onChange({ ...draft, pageSize: event.target.value })}
          value={draft.pageSize}>
          <option value="A4">A4</option>
          <option value="Letter">US Letter</option>
          <option value="Legal">Legal</option>
        </select>
      </label>
      <label>
        Deterministic Mode
        <select
          aria-label="Deterministic Mode"
          onChange={(event) => onChange({ ...draft, deterministicMode: event.target.value })}
          value={draft.deterministicMode}>
          <option value="strict-hash">Strict Reproducible (SHA-256)</option>
          <option value="timestamp-normalized">Timestamp Normalized</option>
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
          {draft.id ? "Update Export Profile" : "Create Export Profile"}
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

interface PdfExportListProps {
  items: Batch5CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch5CrudRecord) => void;
  onDelete: (record: Batch5CrudRecord) => void;
}

function PdfExportList(props: PdfExportListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading deterministic PDF export profiles...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No deterministic PDF export profiles configured yet.</p>;
  }
  return (
    <ul aria-label="PDF Export Profiles" className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong>{" "}
            <span>
              ({record.status}, v{record.version})
            </span>
            <p>
              Format: {String(record.config.templateFormat ?? "html-to-pdf")} | Page:{" "}
              {String(record.config.pageSize ?? "A4")} | Mode:{" "}
              {String(record.config.deterministicMode ?? "strict-hash")}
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

function PdfExportCrudPanel(props: PdfExportCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = usePdfExportCrud(props.auth);

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F24 Deterministic PDF Export"
      className="alcalen-crud-panel"
      data-endpoint={PDF_EXPORT_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F24: Deterministic PDF Export"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          PDF renderer pipeline healthy
        </p>
      )}
      <PdfExportForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <PdfExportList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { PDF_EXPORT_ENDPOINT, PdfExportCrudPanel };
export type { PdfExportCrudPanelProps };
