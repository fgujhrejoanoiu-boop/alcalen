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

const COLLECTIVE_POLL_CONSENSUS_ENDPOINT = BATCH14_ENDPOINTS.f66;

interface CollectivePollConsensusCrudPanelProps {
  auth: Batch14AuthConfig;
}

interface CollectivePollConsensusDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  quorumRule: string;
  deadlineHours: number;
  allowTentativeVotes: boolean;
}

const EMPTY_DRAFT: CollectivePollConsensusDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  quorumRule: "supermajority",
  deadlineHours: 48,
  allowTentativeVotes: true,
};

function draftFromRecord(record: Batch14CrudRecord): CollectivePollConsensusDraft {
  const quorumRule =
    typeof record.config.quorumRule === "string" ? record.config.quorumRule : EMPTY_DRAFT.quorumRule;
  const deadlineHours =
    typeof record.config.deadlineHours === "number" && Number.isFinite(record.config.deadlineHours)
      ? record.config.deadlineHours
      : EMPTY_DRAFT.deadlineHours;
  const allowTentativeVotes =
    typeof record.config.allowTentativeVotes === "boolean"
      ? record.config.allowTentativeVotes
      : EMPTY_DRAFT.allowTentativeVotes;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    quorumRule,
    deadlineHours,
    allowTentativeVotes,
  };
}

function buildCollectivePollConsensusConfig(draft: CollectivePollConsensusDraft): Record<string, unknown> {
  return {
    quorumRule: draft.quorumRule.trim() || "supermajority",
    deadlineHours: Math.max(1, Math.round(draft.deadlineHours)),
    allowTentativeVotes: draft.allowTentativeVotes,
  };
}

function useCollectivePollConsensusCrud(auth: Batch14AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch14CrudState, INITIAL_BATCH14_CRUD_STATE);
  const [draft, setDraft] = useState<CollectivePollConsensusDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch14CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f66");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to load collective poll consensus policies.";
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
      const config = buildCollectivePollConsensusConfig(draft);
      try {
        let record: Batch14CrudRecord;
        if (draft.id) {
          record = await client.update("f66", {
            id: draft.id,
            name: draft.name.trim(),
            status: draft.status,
            config,
            expectedVersion: draft.expectedVersion ?? undefined,
          });
        } else {
          record = await client.create("f66", {
            name: draft.name.trim(),
            status: draft.status,
            config,
          });
        }
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to save collective poll consensus policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch14CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f66", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to delete collective poll consensus policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface CollectivePollConsensusFormProps {
  draft: CollectivePollConsensusDraft;
  mutating: boolean;
  onChange: (next: CollectivePollConsensusDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function CollectivePollConsensusForm(props: CollectivePollConsensusFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  const submitLabel = draft.id ? "Update Collective Poll" : "Create Collective Poll";
  return (
    <form aria-label="Collective Poll Consensus Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Poll Policy Name
        <input
          aria-label="Poll Policy Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Q4 Board Meeting Consensus Poll"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Quorum Rule
        <select
          aria-label="Quorum Rule"
          onChange={(event) => onChange({ ...draft, quorumRule: event.target.value })}
          value={draft.quorumRule}>
          <option value="unanimous">Unanimous</option>
          <option value="supermajority">Supermajority</option>
          <option value="majority">Simple Majority</option>
        </select>
      </label>
      <label>
        Deadline Hours
        <input
          aria-label="Deadline Hours"
          min={1}
          onChange={(event) => onChange({ ...draft, deadlineHours: Number(event.target.value) || 1 })}
          type="number"
          value={draft.deadlineHours}
        />
      </label>
      <label>
        <input
          aria-label="Allow Tentative Votes"
          checked={draft.allowTentativeVotes}
          onChange={(event) => onChange({ ...draft, allowTentativeVotes: event.target.checked })}
          type="checkbox"
        />
        Allow Tentative Votes
      </label>
      <label>
        Status
        <select
          aria-label="Collective Poll Status"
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

interface CollectivePollConsensusListProps {
  items: Batch14CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch14CrudRecord) => void;
  onDelete: (record: Batch14CrudRecord) => void;
}

function CollectivePollConsensusList(props: CollectivePollConsensusListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading collective poll consensus policies...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No collective poll consensus policies configured yet.</p>;
  }
  return (
    <ul aria-label="Collective Poll Consensus Policies" className="alcalen-record-list">
      {props.items.map((record) => {
        const tentativeLabel = record.config.allowTentativeVotes === false ? "Strict" : "Allowed";
        return (
          <li className="alcalen-record-row" key={record.id}>
            <div>
              <strong>{record.name}</strong>{" "}
              <span>
                ({record.status}, v{record.version})
              </span>
              <p>
                Quorum: {String(record.config.quorumRule ?? "supermajority")} | Deadline:{" "}
                {String(record.config.deadlineHours ?? 48)}h | Tentative: {tentativeLabel}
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

function CollectivePollConsensusCrudPanel(props: CollectivePollConsensusCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useCollectivePollConsensusCrud(
    props.auth
  );

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R19-F66 Collective Poll Consensus"
      className="alcalen-crud-panel"
      data-endpoint={COLLECTIVE_POLL_CONSENSUS_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R19-F66: Collective Poll Consensus"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Collective poll consensus healthy
        </p>
      )}
      <CollectivePollConsensusForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <CollectivePollConsensusList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { COLLECTIVE_POLL_CONSENSUS_ENDPOINT, CollectivePollConsensusCrudPanel };
export type { CollectivePollConsensusCrudPanelProps };
