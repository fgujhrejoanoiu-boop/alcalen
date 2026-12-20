"use client";

import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import type { Batch14AuthConfig, Batch14CrudRecord } from "./AlcalenBatch14CrudClient";
import {
  BATCH14_ENDPOINTS,
  createBatch14CrudClient,
  INITIAL_BATCH14_CRUD_STATE,
  reduceBatch14CrudState,
} from "./AlcalenBatch14CrudClient";
import { AlcalenPanelChrome } from "./AlcalenPanelChrome";

const WORKFLOW_TRIGGER_BRIDGE_ENDPOINT = BATCH14_ENDPOINTS.f67;

interface WorkflowTriggerBridgeCrudPanelProps {
  auth: Batch14AuthConfig;
}

interface WorkflowTriggerBridgeDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  triggerEvent: string;
  connectorTarget: string;
  retryOnFailure: boolean;
}

const EMPTY_DRAFT: WorkflowTriggerBridgeDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  triggerEvent: "booking.confirmed",
  connectorTarget: "webhook_hmac",
  retryOnFailure: true,
};

function draftFromRecord(record: Batch14CrudRecord): WorkflowTriggerBridgeDraft {
  const triggerEvent =
    typeof record.config.triggerEvent === "string" ? record.config.triggerEvent : EMPTY_DRAFT.triggerEvent;
  const connectorTarget =
    typeof record.config.connectorTarget === "string"
      ? record.config.connectorTarget
      : EMPTY_DRAFT.connectorTarget;
  const retryOnFailure =
    typeof record.config.retryOnFailure === "boolean"
      ? record.config.retryOnFailure
      : EMPTY_DRAFT.retryOnFailure;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    triggerEvent,
    connectorTarget,
    retryOnFailure,
  };
}

function buildWorkflowTriggerBridgeConfig(draft: WorkflowTriggerBridgeDraft): Record<string, unknown> {
  return {
    triggerEvent: draft.triggerEvent.trim() || "booking.confirmed",
    connectorTarget: draft.connectorTarget.trim() || "webhook_hmac",
    retryOnFailure: draft.retryOnFailure,
  };
}

function useWorkflowTriggerBridgeCrud(auth: Batch14AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch14CrudState, INITIAL_BATCH14_CRUD_STATE);
  const [draft, setDraft] = useState<WorkflowTriggerBridgeDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch14CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f67");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to load workflow trigger bridge rules.";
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
      const config = buildWorkflowTriggerBridgeConfig(draft);
      try {
        let record: Batch14CrudRecord;
        if (draft.id) {
          record = await client.update("f67", {
            id: draft.id,
            name: draft.name.trim(),
            status: draft.status,
            config,
            expectedVersion: draft.expectedVersion ?? undefined,
          });
        } else {
          record = await client.create("f67", {
            name: draft.name.trim(),
            status: draft.status,
            config,
          });
        }
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to save workflow trigger bridge rule.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch14CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f67", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to delete workflow trigger bridge rule.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface WorkflowTriggerBridgeFormProps {
  draft: WorkflowTriggerBridgeDraft;
  mutating: boolean;
  onChange: (next: WorkflowTriggerBridgeDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function WorkflowTriggerBridgeForm(props: WorkflowTriggerBridgeFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  const submitLabel = draft.id ? "Update Workflow Trigger" : "Create Workflow Trigger";
  return (
    <form aria-label="Workflow Trigger Bridge Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Bridge Rule Name
        <input
          aria-label="Bridge Rule Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="CRM Sync On Booking Confirmed"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Trigger Event
        <select
          aria-label="Trigger Event"
          onChange={(event) => onChange({ ...draft, triggerEvent: event.target.value })}
          value={draft.triggerEvent}>
          <option value="booking.confirmed">Booking Confirmed</option>
          <option value="booking.rescheduled">Booking Rescheduled</option>
          <option value="booking.cancelled">Booking Cancelled</option>
          <option value="poll.consensus_reached">Poll Consensus Reached</option>
        </select>
      </label>
      <label>
        Connector Target
        <select
          aria-label="Connector Target"
          onChange={(event) => onChange({ ...draft, connectorTarget: event.target.value })}
          value={draft.connectorTarget}>
          <option value="webhook_hmac">Signed Webhook (HMAC)</option>
          <option value="zapier_rest">Zapier REST Hook</option>
          <option value="make_scenario">Make Scenario</option>
          <option value="n8n_workflow">n8n Workflow</option>
        </select>
      </label>
      <label>
        <input
          aria-label="Retry On Failure"
          checked={draft.retryOnFailure}
          onChange={(event) => onChange({ ...draft, retryOnFailure: event.target.checked })}
          type="checkbox"
        />
        Retry On Failure
      </label>
      <label>
        Status
        <select
          aria-label="Workflow Trigger Status"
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

interface WorkflowTriggerBridgeListProps {
  items: Batch14CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch14CrudRecord) => void;
  onDelete: (record: Batch14CrudRecord) => void;
}

function WorkflowTriggerBridgeList(props: WorkflowTriggerBridgeListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading workflow trigger bridge rules...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No workflow trigger bridge rules configured yet.</p>;
  }
  return (
    <ul aria-label="Workflow Trigger Bridge Rules" className="alcalen-record-list">
      {props.items.map((record) => {
        const retryLabel = record.config.retryOnFailure === false ? "Disabled" : "Enabled";
        return (
          <li className="alcalen-record-row" key={record.id}>
            <div>
              <strong>{record.name}</strong>{" "}
              <span>
                ({record.status}, v{record.version})
              </span>
              <p>
                Event: {String(record.config.triggerEvent ?? "booking.confirmed")} | Target:{" "}
                {String(record.config.connectorTarget ?? "webhook_hmac")} | Retry: {retryLabel}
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

function WorkflowTriggerBridgeCrudPanel(props: WorkflowTriggerBridgeCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useWorkflowTriggerBridgeCrud(
    props.auth
  );

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R19-F67 Workflow Trigger Bridge"
      className="alcalen-crud-panel"
      data-endpoint={WORKFLOW_TRIGGER_BRIDGE_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R19-F67: Workflow Trigger Bridge"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Workflow trigger bridge healthy
        </p>
      )}
      <WorkflowTriggerBridgeForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <WorkflowTriggerBridgeList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { WORKFLOW_TRIGGER_BRIDGE_ENDPOINT, WorkflowTriggerBridgeCrudPanel };
export type { WorkflowTriggerBridgeCrudPanelProps };
