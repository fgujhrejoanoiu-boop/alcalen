"use client";

import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import type { Batch7AuthConfig, Batch7CrudRecord } from "./AlcalenBatch7CrudClient";
import {
  BATCH7_ENDPOINTS,
  createBatch7CrudClient,
  INITIAL_BATCH7_CRUD_STATE,
  reduceBatch7CrudState,
} from "./AlcalenBatch7CrudClient";
import { AlcalenPanelChrome } from "./AlcalenPanelChrome";

const AUTONOMOUS_AGENT_V2_ENDPOINT = BATCH7_ENDPOINTS.f35;

interface AutonomousAgentV2CrudPanelProps {
  auth: Batch7AuthConfig;
}

interface AutonomousAgentV2Draft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  autonomyLevel: string;
  approvalPolicy: string;
  maxStepsPerRun: string;
}

const EMPTY_DRAFT: AutonomousAgentV2Draft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  autonomyLevel: "supervised",
  approvalPolicy: "hitl-high-risk",
  maxStepsPerRun: "12",
};

function draftFromRecord(record: Batch7CrudRecord): AutonomousAgentV2Draft {
  const autonomyLevel =
    typeof record.config.autonomyLevel === "string" ? record.config.autonomyLevel : EMPTY_DRAFT.autonomyLevel;
  const approvalPolicy =
    typeof record.config.approvalPolicy === "string"
      ? record.config.approvalPolicy
      : EMPTY_DRAFT.approvalPolicy;
  const maxStepsPerRun =
    typeof record.config.maxStepsPerRun === "number"
      ? String(record.config.maxStepsPerRun)
      : EMPTY_DRAFT.maxStepsPerRun;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    autonomyLevel,
    approvalPolicy,
    maxStepsPerRun,
  };
}

function buildAutonomousAgentV2Config(draft: AutonomousAgentV2Draft): Record<string, unknown> {
  const maxSteps = Number.parseInt(draft.maxStepsPerRun, 10);
  return {
    autonomyLevel: draft.autonomyLevel.trim() || "supervised",
    approvalPolicy: draft.approvalPolicy.trim() || "hitl-high-risk",
    maxStepsPerRun: Number.isFinite(maxSteps) && maxSteps > 0 ? maxSteps : 12,
  };
}

function useAutonomousAgentV2Crud(auth: Batch7AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch7CrudState, INITIAL_BATCH7_CRUD_STATE);
  const [draft, setDraft] = useState<AutonomousAgentV2Draft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch7CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f35");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load autonomous agent profiles.";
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
      const config = buildAutonomousAgentV2Config(draft);
      try {
        const record = draft.id
          ? await client.update("f35", {
              id: draft.id,
              name: draft.name.trim(),
              status: draft.status,
              config,
              expectedVersion: draft.expectedVersion ?? undefined,
            })
          : await client.create("f35", { name: draft.name.trim(), status: draft.status, config });
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to save autonomous agent profile.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch7CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f35", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to delete autonomous agent profile.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface AutonomousAgentV2FormProps {
  draft: AutonomousAgentV2Draft;
  mutating: boolean;
  onChange: (next: AutonomousAgentV2Draft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function AutonomousAgentV2Form(props: AutonomousAgentV2FormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  return (
    <form aria-label="Autonomous Agent v2 Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Agent Profile Name
        <input
          aria-label="Agent Profile Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Operations Coordinator v2"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Autonomy Level
        <select
          aria-label="Autonomy Level"
          onChange={(event) => onChange({ ...draft, autonomyLevel: event.target.value })}
          value={draft.autonomyLevel}>
          <option value="supervised">Supervised</option>
          <option value="guided">Guided</option>
          <option value="autonomous">Autonomous</option>
        </select>
      </label>
      <label>
        Approval Policy
        <select
          aria-label="Approval Policy"
          onChange={(event) => onChange({ ...draft, approvalPolicy: event.target.value })}
          value={draft.approvalPolicy}>
          <option value="hitl-high-risk">HITL High Risk</option>
          <option value="hitl-always">HITL Always</option>
          <option value="policy-auto">Policy Auto</option>
        </select>
      </label>
      <label>
        Max Steps Per Run
        <input
          aria-label="Max Steps Per Run"
          min="1"
          onChange={(event) => onChange({ ...draft, maxStepsPerRun: event.target.value })}
          type="number"
          value={draft.maxStepsPerRun}
        />
      </label>
      <label>
        Status
        <select
          aria-label="Agent Status"
          onChange={(event) => onChange({ ...draft, status: event.target.value })}
          value={draft.status}>
          <option value="active">Active</option>
          <option value="paused">Paused</option>
          <option value="draft">Draft</option>
        </select>
      </label>
      <div className="alcalen-form-actions">
        <button disabled={mutating} type="submit">
          {draft.id ? "Update Agent Profile" : "Create Agent Profile"}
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

interface AutonomousAgentV2ListProps {
  items: Batch7CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch7CrudRecord) => void;
  onDelete: (record: Batch7CrudRecord) => void;
}

function AutonomousAgentV2List(props: AutonomousAgentV2ListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading autonomous agent profiles...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No autonomous agent profiles configured yet.</p>;
  }
  return (
    <ul aria-label="Autonomous Agent Profiles" className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong>{" "}
            <span>
              ({record.status}, v{record.version})
            </span>
            <p>
              Autonomy: {String(record.config.autonomyLevel ?? "supervised")} | Approval:{" "}
              {String(record.config.approvalPolicy ?? "hitl-high-risk")} | Max Steps:{" "}
              {String(record.config.maxStepsPerRun ?? 12)}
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

function AutonomousAgentV2CrudPanel(props: AutonomousAgentV2CrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useAutonomousAgentV2Crud(
    props.auth
  );

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F35 Autonomous Agent v2 Orchestration"
      className="alcalen-crud-panel"
      data-endpoint={AUTONOMOUS_AGENT_V2_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F35: Autonomous Agent v2"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Autonomous agent v2 control plane healthy
        </p>
      )}
      <AutonomousAgentV2Form
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <AutonomousAgentV2List
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { AUTONOMOUS_AGENT_V2_ENDPOINT, AutonomousAgentV2CrudPanel };
export type { AutonomousAgentV2CrudPanelProps };
