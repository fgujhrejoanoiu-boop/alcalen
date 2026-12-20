"use client";

import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import type { Batch10AuthConfig, Batch10CrudRecord } from "./AlcalenBatch10CrudClient";
import {
  BATCH10_ENDPOINTS,
  createBatch10CrudClient,
  INITIAL_BATCH10_CRUD_STATE,
  reduceBatch10CrudState,
} from "./AlcalenBatch10CrudClient";
import { AlcalenPanelChrome } from "./AlcalenPanelChrome";

const INVOICE_NINJA_HANDOFF_ENDPOINT = BATCH10_ENDPOINTS.f49;

interface InvoiceNinjaHandoffCrudPanelProps {
  auth: Batch10AuthConfig;
}

interface InvoiceNinjaHandoffDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  billingTrigger: string;
  paymentTermsDays: string;
  autoSendInvoice: string;
}

const EMPTY_DRAFT: InvoiceNinjaHandoffDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  billingTrigger: "on-completion",
  paymentTermsDays: "14",
  autoSendInvoice: "enabled",
};

function draftFromRecord(record: Batch10CrudRecord): InvoiceNinjaHandoffDraft {
  const billingTrigger =
    typeof record.config.billingTrigger === "string"
      ? record.config.billingTrigger
      : EMPTY_DRAFT.billingTrigger;
  const paymentTermsDays =
    typeof record.config.paymentTermsDays === "number" || typeof record.config.paymentTermsDays === "string"
      ? String(record.config.paymentTermsDays)
      : EMPTY_DRAFT.paymentTermsDays;
  let autoSendInvoice = EMPTY_DRAFT.autoSendInvoice;
  if (typeof record.config.autoSendInvoice === "boolean") {
    autoSendInvoice = record.config.autoSendInvoice ? "enabled" : "disabled";
  } else if (typeof record.config.autoSendInvoice === "string") {
    autoSendInvoice = record.config.autoSendInvoice;
  }
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    billingTrigger,
    paymentTermsDays,
    autoSendInvoice,
  };
}

function buildInvoiceNinjaHandoffConfig(draft: InvoiceNinjaHandoffDraft): Record<string, unknown> {
  const parsedTerms = Number(draft.paymentTermsDays);
  const paymentTermsDays = Number.isFinite(parsedTerms) && parsedTerms >= 0 ? parsedTerms : 14;
  return {
    billingTrigger: draft.billingTrigger.trim() || "on-completion",
    paymentTermsDays,
    autoSendInvoice: draft.autoSendInvoice === "enabled",
  };
}

function useInvoiceNinjaHandoffCrud(auth: Batch10AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch10CrudState, INITIAL_BATCH10_CRUD_STATE);
  const [draft, setDraft] = useState<InvoiceNinjaHandoffDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch10CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f49");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load Invoice Ninja handoff rules.";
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
      const config = buildInvoiceNinjaHandoffConfig(draft);
      try {
        const record = draft.id
          ? await client.update("f49", {
              id: draft.id,
              name: draft.name.trim(),
              status: draft.status,
              config,
              expectedVersion: draft.expectedVersion ?? undefined,
            })
          : await client.create("f49", { name: draft.name.trim(), status: draft.status, config });
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to save Invoice Ninja handoff rule.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch10CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f49", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to delete Invoice Ninja handoff rule.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface InvoiceNinjaHandoffFormProps {
  draft: InvoiceNinjaHandoffDraft;
  mutating: boolean;
  onChange: (next: InvoiceNinjaHandoffDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function InvoiceNinjaHandoffForm(props: InvoiceNinjaHandoffFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  return (
    <form aria-label="Invoice Ninja Handoff Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Handoff Rule Name
        <input
          aria-label="Handoff Rule Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Enterprise Advisory Net-14"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Billing Trigger
        <select
          aria-label="Billing Trigger"
          onChange={(event) => onChange({ ...draft, billingTrigger: event.target.value })}
          value={draft.billingTrigger}>
          <option value="on-completion">On Completion</option>
          <option value="on-booking">On Booking</option>
          <option value="on-no-show">On No-Show</option>
        </select>
      </label>
      <label>
        Payment Terms (Days)
        <input
          aria-label="Payment Terms Days"
          onChange={(event) => onChange({ ...draft, paymentTermsDays: event.target.value })}
          placeholder="14"
          type="text"
          value={draft.paymentTermsDays}
        />
      </label>
      <label>
        Auto-Send Invoice
        <select
          aria-label="Auto-Send Invoice"
          onChange={(event) => onChange({ ...draft, autoSendInvoice: event.target.value })}
          value={draft.autoSendInvoice}>
          <option value="enabled">Enabled</option>
          <option value="disabled">Draft Only</option>
        </select>
      </label>
      <label>
        Status
        <select
          aria-label="Handoff Rule Status"
          onChange={(event) => onChange({ ...draft, status: event.target.value })}
          value={draft.status}>
          <option value="active">Active</option>
          <option value="paused">Paused</option>
          <option value="draft">Draft</option>
        </select>
      </label>
      <div className="alcalen-form-actions">
        <button disabled={mutating} type="submit">
          {draft.id ? "Update Handoff Rule" : "Create Handoff Rule"}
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

interface InvoiceNinjaHandoffListProps {
  items: Batch10CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch10CrudRecord) => void;
  onDelete: (record: Batch10CrudRecord) => void;
}

function InvoiceNinjaHandoffList(props: InvoiceNinjaHandoffListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading Invoice Ninja handoff rules...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No Invoice Ninja handoff rules configured yet.</p>;
  }
  return (
    <ul aria-label="Invoice Ninja Handoff Rules" className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong>{" "}
            <span>
              ({record.status}, v{record.version})
            </span>
            <p>
              Trigger: {String(record.config.billingTrigger ?? "on-completion")} | Terms: Net-
              {String(record.config.paymentTermsDays ?? 14)} | Auto-Send:{" "}
              {record.config.autoSendInvoice === false ? "Draft Only" : "Enabled"}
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

function InvoiceNinjaHandoffCrudPanel(props: InvoiceNinjaHandoffCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useInvoiceNinjaHandoffCrud(
    props.auth
  );

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F49 R20 Invoice Ninja Handoff Bridge"
      className="alcalen-crud-panel"
      data-endpoint={INVOICE_NINJA_HANDOFF_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F49: R20 Invoice Ninja Handoff Bridge"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Invoice Ninja handoff bridge healthy
        </p>
      )}
      <InvoiceNinjaHandoffForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <InvoiceNinjaHandoffList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { INVOICE_NINJA_HANDOFF_ENDPOINT, InvoiceNinjaHandoffCrudPanel };
export type { InvoiceNinjaHandoffCrudPanelProps };
