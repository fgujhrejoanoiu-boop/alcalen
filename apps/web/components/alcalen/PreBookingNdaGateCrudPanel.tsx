"use client";

import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import type { Batch12AuthConfig, Batch12CrudRecord } from "./AlcalenBatch12CrudClient";
import {
  BATCH12_ENDPOINTS,
  createBatch12CrudClient,
  INITIAL_BATCH12_CRUD_STATE,
  reduceBatch12CrudState,
} from "./AlcalenBatch12CrudClient";
import { AlcalenPanelChrome } from "./AlcalenPanelChrome";

const PRE_BOOKING_NDA_GATE_ENDPOINT = BATCH12_ENDPOINTS.f56;

interface PreBookingNdaGateCrudPanelProps {
  auth: Batch12AuthConfig;
}

interface PreBookingNdaGateDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  documentVersion: string;
  signatureMode: string;
  blockUntilSigned: boolean;
}

const EMPTY_DRAFT: PreBookingNdaGateDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  documentVersion: "nda-v3.2",
  signatureMode: "typed_consent",
  blockUntilSigned: true,
};

function draftFromRecord(record: Batch12CrudRecord): PreBookingNdaGateDraft {
  const documentVersion =
    typeof record.config.documentVersion === "string"
      ? record.config.documentVersion
      : EMPTY_DRAFT.documentVersion;
  const signatureMode =
    typeof record.config.signatureMode === "string" ? record.config.signatureMode : EMPTY_DRAFT.signatureMode;
  const blockUntilSigned =
    typeof record.config.blockUntilSigned === "boolean"
      ? record.config.blockUntilSigned
      : EMPTY_DRAFT.blockUntilSigned;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    documentVersion,
    signatureMode,
    blockUntilSigned,
  };
}

function buildPreBookingNdaGateConfig(draft: PreBookingNdaGateDraft): Record<string, unknown> {
  return {
    documentVersion: draft.documentVersion.trim() || "nda-v3.2",
    signatureMode: draft.signatureMode.trim() || "typed_consent",
    blockUntilSigned: draft.blockUntilSigned,
  };
}

function usePreBookingNdaGateCrud(auth: Batch12AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch12CrudState, INITIAL_BATCH12_CRUD_STATE);
  const [draft, setDraft] = useState<PreBookingNdaGateDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch12CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f56");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to load pre-booking NDA gate policies.";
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
      const config = buildPreBookingNdaGateConfig(draft);
      try {
        let record: Batch12CrudRecord;
        if (draft.id) {
          record = await client.update("f56", {
            id: draft.id,
            name: draft.name.trim(),
            status: draft.status,
            config,
            expectedVersion: draft.expectedVersion ?? undefined,
          });
        } else {
          record = await client.create("f56", {
            name: draft.name.trim(),
            status: draft.status,
            config,
          });
        }
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to save pre-booking NDA gate policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch12CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f56", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to delete pre-booking NDA gate policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface PreBookingNdaGateFormProps {
  draft: PreBookingNdaGateDraft;
  mutating: boolean;
  onChange: (next: PreBookingNdaGateDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function PreBookingNdaGateForm(props: PreBookingNdaGateFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  const submitLabel = draft.id ? "Update NDA Gate Policy" : "Create NDA Gate Policy";
  return (
    <form aria-label="Pre-Booking NDA Gate Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Policy Name
        <input
          aria-label="Policy Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Enterprise Mutual NDA Gate"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Document Version
        <input
          aria-label="Document Version"
          onChange={(event) => onChange({ ...draft, documentVersion: event.target.value })}
          placeholder="nda-v3.2"
          type="text"
          value={draft.documentVersion}
        />
      </label>
      <label>
        Signature Mode
        <select
          aria-label="Signature Mode"
          onChange={(event) => onChange({ ...draft, signatureMode: event.target.value })}
          value={draft.signatureMode}>
          <option value="typed_consent">Typed Consent</option>
          <option value="drawn_signature">Drawn Signature</option>
          <option value="esign_redirect">E-Sign Redirect</option>
        </select>
      </label>
      <label>
        <input
          aria-label="Block Booking Until Signed"
          checked={draft.blockUntilSigned}
          onChange={(event) => onChange({ ...draft, blockUntilSigned: event.target.checked })}
          type="checkbox"
        />
        Block Booking Until Signed
      </label>
      <label>
        Status
        <select
          aria-label="NDA Gate Policy Status"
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

interface PreBookingNdaGateListProps {
  items: Batch12CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch12CrudRecord) => void;
  onDelete: (record: Batch12CrudRecord) => void;
}

function PreBookingNdaGateList(props: PreBookingNdaGateListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading pre-booking NDA gate policies...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No pre-booking NDA gate policies configured yet.</p>;
  }
  return (
    <ul aria-label="Pre-Booking NDA Gate Policies" className="alcalen-record-list">
      {props.items.map((record) => {
        const blockLabel = record.config.blockUntilSigned === false ? "Optional" : "Required";
        return (
          <li className="alcalen-record-row" key={record.id}>
            <div>
              <strong>{record.name}</strong>{" "}
              <span>
                ({record.status}, v{record.version})
              </span>
              <p>
                Doc: {String(record.config.documentVersion ?? "nda-v3.2")} | Mode:{" "}
                {String(record.config.signatureMode ?? "typed_consent")} | Gate: {blockLabel}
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

function PreBookingNdaGateCrudPanel(props: PreBookingNdaGateCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = usePreBookingNdaGateCrud(
    props.auth
  );

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F56 R33 Pre-Booking NDA & Consent Gate"
      className="alcalen-crud-panel"
      data-endpoint={PRE_BOOKING_NDA_GATE_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F56: R33 Pre-Booking NDA & Consent Gate"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Pre-booking NDA gate healthy
        </p>
      )}
      <PreBookingNdaGateForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <PreBookingNdaGateList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { PRE_BOOKING_NDA_GATE_ENDPOINT, PreBookingNdaGateCrudPanel };
export type { PreBookingNdaGateCrudPanelProps };
