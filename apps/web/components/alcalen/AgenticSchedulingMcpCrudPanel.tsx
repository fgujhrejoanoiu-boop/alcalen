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

const AGENTIC_SCHEDULING_MCP_ENDPOINT = BATCH14_ENDPOINTS.f69;

interface AgenticSchedulingMcpCrudPanelProps {
  auth: Batch14AuthConfig;
}

interface AgenticSchedulingMcpDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  toolScope: string;
  maxAutoBookingsPerDay: number;
  requireHumanApproval: boolean;
}

const EMPTY_DRAFT: AgenticSchedulingMcpDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  toolScope: "read_and_propose",
  maxAutoBookingsPerDay: 5,
  requireHumanApproval: true,
};

function draftFromRecord(record: Batch14CrudRecord): AgenticSchedulingMcpDraft {
  const toolScope =
    typeof record.config.toolScope === "string" ? record.config.toolScope : EMPTY_DRAFT.toolScope;
  const maxAutoBookingsPerDay =
    typeof record.config.maxAutoBookingsPerDay === "number" &&
    Number.isFinite(record.config.maxAutoBookingsPerDay)
      ? record.config.maxAutoBookingsPerDay
      : EMPTY_DRAFT.maxAutoBookingsPerDay;
  const requireHumanApproval =
    typeof record.config.requireHumanApproval === "boolean"
      ? record.config.requireHumanApproval
      : EMPTY_DRAFT.requireHumanApproval;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    toolScope,
    maxAutoBookingsPerDay,
    requireHumanApproval,
  };
}

function buildAgenticSchedulingMcpConfig(draft: AgenticSchedulingMcpDraft): Record<string, unknown> {
  return {
    toolScope: draft.toolScope.trim() || "read_and_propose",
    maxAutoBookingsPerDay: Math.max(0, Math.round(draft.maxAutoBookingsPerDay)),
    requireHumanApproval: draft.requireHumanApproval,
  };
}

function useAgenticSchedulingMcpCrud(auth: Batch14AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch14CrudState, INITIAL_BATCH14_CRUD_STATE);
  const [draft, setDraft] = useState<AgenticSchedulingMcpDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch14CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f69");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to load agentic scheduling MCP policies.";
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
      const config = buildAgenticSchedulingMcpConfig(draft);
      try {
        let record: Batch14CrudRecord;
        if (draft.id) {
          record = await client.update("f69", {
            id: draft.id,
            name: draft.name.trim(),
            status: draft.status,
            config,
            expectedVersion: draft.expectedVersion ?? undefined,
          });
        } else {
          record = await client.create("f69", {
            name: draft.name.trim(),
            status: draft.status,
            config,
          });
        }
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to save agentic scheduling MCP policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch14CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f69", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to delete agentic scheduling MCP policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface AgenticSchedulingMcpFormProps {
  draft: AgenticSchedulingMcpDraft;
  mutating: boolean;
  onChange: (next: AgenticSchedulingMcpDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function AgenticSchedulingMcpForm(props: AgenticSchedulingMcpFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  const submitLabel = draft.id ? "Update MCP Policy" : "Create MCP Policy";
  return (
    <form aria-label="Agentic Scheduling MCP Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        MCP Policy Name
        <input
          aria-label="MCP Policy Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Concierge Scheduling Agent"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Tool Scope
        <select
          aria-label="Tool Scope"
          onChange={(event) => onChange({ ...draft, toolScope: event.target.value })}
          value={draft.toolScope}>
          <option value="read_only">Read Only</option>
          <option value="read_and_propose">Read & Propose</option>
          <option value="autonomous_booking">Autonomous Booking</option>
        </select>
      </label>
      <label>
        Max Auto Bookings / Day
        <input
          aria-label="Max Auto Bookings / Day"
          min={0}
          onChange={(event) => onChange({ ...draft, maxAutoBookingsPerDay: Number(event.target.value) || 0 })}
          type="number"
          value={draft.maxAutoBookingsPerDay}
        />
      </label>
      <label>
        <input
          aria-label="Require Human Approval"
          checked={draft.requireHumanApproval}
          onChange={(event) => onChange({ ...draft, requireHumanApproval: event.target.checked })}
          type="checkbox"
        />
        Require Human Approval
      </label>
      <label>
        Status
        <select
          aria-label="Agentic Scheduling MCP Status"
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

interface AgenticSchedulingMcpListProps {
  items: Batch14CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch14CrudRecord) => void;
  onDelete: (record: Batch14CrudRecord) => void;
}

function AgenticSchedulingMcpList(props: AgenticSchedulingMcpListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading agentic scheduling MCP policies...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No agentic scheduling MCP policies configured yet.</p>;
  }
  return (
    <ul aria-label="Agentic Scheduling MCP Policies" className="alcalen-record-list">
      {props.items.map((record) => {
        const approvalLabel = record.config.requireHumanApproval === false ? "Auto" : "HITL";
        return (
          <li className="alcalen-record-row" key={record.id}>
            <div>
              <strong>{record.name}</strong>{" "}
              <span>
                ({record.status}, v{record.version})
              </span>
              <p>
                Scope: {String(record.config.toolScope ?? "read_and_propose")} | Cap:{" "}
                {String(record.config.maxAutoBookingsPerDay ?? 5)}/day | Approval: {approvalLabel}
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

function AgenticSchedulingMcpCrudPanel(props: AgenticSchedulingMcpCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useAgenticSchedulingMcpCrud(
    props.auth
  );

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R19-F69 Agentic Scheduling MCP"
      className="alcalen-crud-panel"
      data-endpoint={AGENTIC_SCHEDULING_MCP_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R19-F69: Agentic Scheduling MCP"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Agentic scheduling MCP healthy
        </p>
      )}
      <AgenticSchedulingMcpForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <AgenticSchedulingMcpList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { AGENTIC_SCHEDULING_MCP_ENDPOINT, AgenticSchedulingMcpCrudPanel };
export type { AgenticSchedulingMcpCrudPanelProps };
