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

const MCP_GATEWAY_ENDPOINT = BATCH3_ENDPOINTS.f12;

interface McpGatewayCrudPanelProps {
  auth: Batch3AuthConfig;
}

interface McpGatewayDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  toolNamespace: string;
  executionMode: string;
  maxCallsPerMinute: string;
}

const EMPTY_DRAFT: McpGatewayDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  toolNamespace: "calendar.bookings",
  executionMode: "read-only",
  maxCallsPerMinute: "60",
};

function draftFromRecord(record: Batch3CrudRecord): McpGatewayDraft {
  const toolNamespace =
    typeof record.config.toolNamespace === "string" ? record.config.toolNamespace : EMPTY_DRAFT.toolNamespace;
  const executionMode =
    typeof record.config.executionMode === "string" ? record.config.executionMode : EMPTY_DRAFT.executionMode;
  const maxCallsPerMinute =
    typeof record.config.maxCallsPerMinute === "number"
      ? String(record.config.maxCallsPerMinute)
      : EMPTY_DRAFT.maxCallsPerMinute;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    toolNamespace,
    executionMode,
    maxCallsPerMinute,
  };
}

function useMcpGatewayCrud(auth: Batch3AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch3CrudState, INITIAL_BATCH3_CRUD_STATE);
  const [draft, setDraft] = useState<McpGatewayDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch3CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f12");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load MCP gateway policies.";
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
        toolNamespace: draft.toolNamespace.trim() || "calendar.bookings",
        executionMode: draft.executionMode,
        maxCallsPerMinute: Number(draft.maxCallsPerMinute) || 60,
      };
      try {
        const record = draft.id
          ? await client.update("f12", {
              id: draft.id,
              name: draft.name.trim(),
              status: draft.status,
              config,
              expectedVersion: draft.expectedVersion ?? undefined,
            })
          : await client.create("f12", {
              name: draft.name.trim(),
              status: draft.status,
              config,
            });
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to save MCP gateway policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch3CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f12", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to delete MCP gateway policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface McpGatewayFormProps {
  draft: McpGatewayDraft;
  mutating: boolean;
  onChange: (next: McpGatewayDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function McpGatewayForm(props: McpGatewayFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  return (
    <form aria-label="MCP Gateway Policy Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Gateway Policy Name
        <input
          aria-label="Gateway Policy Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Booking Availability MCP Route"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Tool Namespace
        <input
          aria-label="Tool Namespace"
          onChange={(event) => onChange({ ...draft, toolNamespace: event.target.value })}
          type="text"
          value={draft.toolNamespace}
        />
      </label>
      <label>
        Execution Mode
        <select
          aria-label="Execution Mode"
          onChange={(event) => onChange({ ...draft, executionMode: event.target.value })}
          value={draft.executionMode}>
          <option value="read-only">Read Only</option>
          <option value="read-write">Read / Write</option>
          <option value="sandbox">Sandbox</option>
        </select>
      </label>
      <label>
        Max Calls / Min
        <input
          aria-label="Maximum Calls Per Minute"
          min="1"
          onChange={(event) => onChange({ ...draft, maxCallsPerMinute: event.target.value })}
          type="number"
          value={draft.maxCallsPerMinute}
        />
      </label>
      <label>
        Status
        <select
          aria-label="Gateway Policy Status"
          onChange={(event) => onChange({ ...draft, status: event.target.value })}
          value={draft.status}>
          <option value="active">Active</option>
          <option value="paused">Paused</option>
          <option value="draft">Draft</option>
        </select>
      </label>
      <div className="alcalen-form-actions">
        <button disabled={mutating} type="submit">
          {draft.id ? "Update Policy" : "Create Policy"}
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

interface McpGatewayListProps {
  items: Batch3CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch3CrudRecord) => void;
  onDelete: (record: Batch3CrudRecord) => void;
}

function McpGatewayList(props: McpGatewayListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading MCP gateway policies...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No MCP gateway policies configured yet.</p>;
  }
  return (
    <ul aria-label="MCP Gateway Policies" className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong>{" "}
            <span>
              ({record.status}, v{record.version})
            </span>
            <p>
              Namespace: {String(record.config.toolNamespace ?? "calendar.bookings")} | Mode:{" "}
              {String(record.config.executionMode ?? "read-only")}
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

function McpGatewayCrudPanel(props: McpGatewayCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useMcpGatewayCrud(props.auth);

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F12 Typed MCP Gateway"
      className="alcalen-crud-panel"
      data-endpoint={MCP_GATEWAY_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F12: Typed MCP Gateway"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          MCP gateway healthy
        </p>
      )}
      <McpGatewayForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <McpGatewayList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { MCP_GATEWAY_ENDPOINT, McpGatewayCrudPanel };
export type { McpGatewayCrudPanelProps };
