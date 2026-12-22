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

const EMAIL_EDGE_NEGOTIATOR_ENDPOINT = BATCH11_ENDPOINTS.f51;

interface EmailEdgeNegotiatorCrudPanelProps {
  auth: Batch11AuthConfig;
}

interface EmailEdgeNegotiatorDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  ccAddress: string;
  negotiationTone: string;
  maxProposedSlots: string;
}

const EMPTY_DRAFT: EmailEdgeNegotiatorDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  ccAddress: "concierge@alcalen.io",
  negotiationTone: "concise",
  maxProposedSlots: "3",
};

function draftFromRecord(record: Batch11CrudRecord): EmailEdgeNegotiatorDraft {
  const ccAddress =
    typeof record.config.ccAddress === "string" ? record.config.ccAddress : EMPTY_DRAFT.ccAddress;
  const negotiationTone =
    typeof record.config.negotiationTone === "string"
      ? record.config.negotiationTone
      : EMPTY_DRAFT.negotiationTone;
  let maxProposedSlots = EMPTY_DRAFT.maxProposedSlots;
  if (
    typeof record.config.maxProposedSlots === "number" ||
    typeof record.config.maxProposedSlots === "string"
  ) {
    maxProposedSlots = String(record.config.maxProposedSlots);
  }
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    ccAddress,
    negotiationTone,
    maxProposedSlots,
  };
}

function buildEmailEdgeNegotiatorConfig(draft: EmailEdgeNegotiatorDraft): Record<string, unknown> {
  const parsedSlots = Number(draft.maxProposedSlots);
  const maxProposedSlots = Number.isFinite(parsedSlots) && parsedSlots > 0 ? parsedSlots : 3;
  return {
    ccAddress: draft.ccAddress.trim() || "concierge@alcalen.io",
    negotiationTone: draft.negotiationTone.trim() || "concise",
    maxProposedSlots,
  };
}

function useEmailEdgeNegotiatorCrud(auth: Batch11AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch11CrudState, INITIAL_BATCH11_CRUD_STATE);
  const [draft, setDraft] = useState<EmailEdgeNegotiatorDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch11CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f51");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to load email edge negotiator policies.";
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
      const config = buildEmailEdgeNegotiatorConfig(draft);
      try {
        let record: Batch11CrudRecord;
        if (draft.id) {
          record = await client.update("f51", {
            id: draft.id,
            name: draft.name.trim(),
            status: draft.status,
            config,
            expectedVersion: draft.expectedVersion ?? undefined,
          });
        } else {
          record = await client.create("f51", {
            name: draft.name.trim(),
            status: draft.status,
            config,
          });
        }
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to save email edge negotiator policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch11CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f51", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to delete email edge negotiator policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface EmailEdgeNegotiatorFormProps {
  draft: EmailEdgeNegotiatorDraft;
  mutating: boolean;
  onChange: (next: EmailEdgeNegotiatorDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function EmailEdgeNegotiatorForm(props: EmailEdgeNegotiatorFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  const submitLabel = draft.id ? "Update Negotiator Policy" : "Create Negotiator Policy";
  return (
    <form aria-label="Email Edge Negotiator Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Policy Name
        <input
          aria-label="Policy Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Executive CC AI Concierge"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        CC Routing Address
        <input
          aria-label="CC Routing Address"
          onChange={(event) => onChange({ ...draft, ccAddress: event.target.value })}
          placeholder="concierge@alcalen.io"
          type="text"
          value={draft.ccAddress}
        />
      </label>
      <label>
        Negotiation Tone
        <select
          aria-label="Negotiation Tone"
          onChange={(event) => onChange({ ...draft, negotiationTone: event.target.value })}
          value={draft.negotiationTone}>
          <option value="concise">Concise</option>
          <option value="warm">Warm</option>
          <option value="formal">Formal</option>
        </select>
      </label>
      <label>
        Max Proposed Slots
        <input
          aria-label="Max Proposed Slots"
          onChange={(event) => onChange({ ...draft, maxProposedSlots: event.target.value })}
          placeholder="3"
          type="text"
          value={draft.maxProposedSlots}
        />
      </label>
      <label>
        Status
        <select
          aria-label="Negotiator Policy Status"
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

interface EmailEdgeNegotiatorListProps {
  items: Batch11CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch11CrudRecord) => void;
  onDelete: (record: Batch11CrudRecord) => void;
}

function EmailEdgeNegotiatorList(props: EmailEdgeNegotiatorListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading email edge negotiator policies...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No email edge negotiator policies configured yet.</p>;
  }
  return (
    <ul aria-label="Email Edge Negotiator Policies" className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong>{" "}
            <span>
              ({record.status}, v{record.version})
            </span>
            <p>
              CC: {String(record.config.ccAddress ?? "concierge@alcalen.io")} | Tone:{" "}
              {String(record.config.negotiationTone ?? "concise")} | Max Slots:{" "}
              {String(record.config.maxProposedSlots ?? 3)}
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

function EmailEdgeNegotiatorCrudPanel(props: EmailEdgeNegotiatorCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useEmailEdgeNegotiatorCrud(
    props.auth
  );

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F51 R25 Email Edge Negotiator"
      className="alcalen-crud-panel"
      data-endpoint={EMAIL_EDGE_NEGOTIATOR_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F51: R25 Email Edge Negotiator"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Email edge negotiator healthy
        </p>
      )}
      <EmailEdgeNegotiatorForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <EmailEdgeNegotiatorList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { EMAIL_EDGE_NEGOTIATOR_ENDPOINT, EmailEdgeNegotiatorCrudPanel };
export type { EmailEdgeNegotiatorCrudPanelProps };
