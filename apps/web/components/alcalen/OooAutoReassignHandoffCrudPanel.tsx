"use client";

import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import type { Batch15AuthConfig, Batch15CrudRecord } from "./AlcalenBatch15CrudClient";
import {
  BATCH15_ENDPOINTS,
  createBatch15CrudClient,
  INITIAL_BATCH15_CRUD_STATE,
  reduceBatch15CrudState,
} from "./AlcalenBatch15CrudClient";
import { AlcalenPanelChrome } from "./AlcalenPanelChrome";

const OOO_AUTO_REASSIGN_HANDOFF_ENDPOINT = BATCH15_ENDPOINTS.f73;

interface OooAutoReassignHandoffCrudPanelProps {
  auth: Batch15AuthConfig;
}

interface OooAutoReassignHandoffDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  fallbackStrategy: string;
  leadTimeHours: number;
  notifyInvitee: boolean;
}

const EMPTY_DRAFT: OooAutoReassignHandoffDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  fallbackStrategy: "round_robin",
  leadTimeHours: 24,
  notifyInvitee: true,
};

function draftFromRecord(record: Batch15CrudRecord): OooAutoReassignHandoffDraft {
  const fallbackStrategy =
    typeof record.config.fallbackStrategy === "string"
      ? record.config.fallbackStrategy
      : EMPTY_DRAFT.fallbackStrategy;
  const leadTimeHours =
    typeof record.config.leadTimeHours === "number" && Number.isFinite(record.config.leadTimeHours)
      ? record.config.leadTimeHours
      : EMPTY_DRAFT.leadTimeHours;
  const notifyInvitee =
    typeof record.config.notifyInvitee === "boolean"
      ? record.config.notifyInvitee
      : EMPTY_DRAFT.notifyInvitee;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    fallbackStrategy,
    leadTimeHours,
    notifyInvitee,
  };
}

function buildOooAutoReassignHandoffConfig(draft: OooAutoReassignHandoffDraft): Record<string, unknown> {
  return {
    fallbackStrategy: draft.fallbackStrategy.trim() || "round_robin",
    leadTimeHours: Math.max(1, Math.round(draft.leadTimeHours)),
    notifyInvitee: draft.notifyInvitee,
  };
}

function useOooAutoReassignHandoffCrud(auth: Batch15AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch15CrudState, INITIAL_BATCH15_CRUD_STATE);
  const [draft, setDraft] = useState<OooAutoReassignHandoffDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch15CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f73");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to load OOO auto-reassign handoff rules.";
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
      const config = buildOooAutoReassignHandoffConfig(draft);
      try {
        let record: Batch15CrudRecord;
        if (draft.id) {
          record = await client.update("f73", {
            id: draft.id,
            name: draft.name.trim(),
            status: draft.status,
            config,
            expectedVersion: draft.expectedVersion ?? undefined,
          });
        } else {
          record = await client.create("f73", {
            name: draft.name.trim(),
            status: draft.status,
            config,
          });
        }
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to save OOO auto-reassign handoff rule.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch15CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f73", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to delete OOO auto-reassign handoff rule.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface OooAutoReassignHandoffFormProps {
  draft: OooAutoReassignHandoffDraft;
  mutating: boolean;
  onChange: (next: OooAutoReassignHandoffDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function OooAutoReassignHandoffForm(props: OooAutoReassignHandoffFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  const submitLabel = draft.id ? "Update Handoff Rule" : "Create Handoff Rule";
  return (
    <form aria-label="OOO Auto-Reassign Handoff Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Rule Name
        <input
          aria-label="Handoff Rule Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="APAC AE Leave Auto-Handoff"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Fallback Strategy
        <select
          aria-label="Fallback Strategy"
          onChange={(event) => onChange({ ...draft, fallbackStrategy: event.target.value })}
          value={draft.fallbackStrategy}>
          <option value="round_robin">Round Robin</option>
          <option value="backup_host">Backup Host</option>
          <option value="manager_escalation">Manager Escalation</option>
        </select>
      </label>
      <label>
        Lead Time Hours
        <input
          aria-label="Lead Time Hours"
          min={1}
          onChange={(event) => onChange({ ...draft, leadTimeHours: Number(event.target.value) || 1 })}
          type="number"
          value={draft.leadTimeHours}
        />
      </label>
      <label>
        <input
          aria-label="Notify Invitee"
          checked={draft.notifyInvitee}
          onChange={(event) => onChange({ ...draft, notifyInvitee: event.target.checked })}
          type="checkbox"
        />
        Notify Invitee
      </label>
      <label>
        Status
        <select
          aria-label="OOO Handoff Status"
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

interface OooAutoReassignHandoffListProps {
  items: Batch15CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch15CrudRecord) => void;
  onDelete: (record: Batch15CrudRecord) => void;
}

function OooAutoReassignHandoffList(props: OooAutoReassignHandoffListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading OOO auto-reassign handoff rules...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No OOO auto-reassign handoff rules configured yet.</p>;
  }
  return (
    <ul aria-label="OOO Auto-Reassign Handoff Rules" className="alcalen-record-list">
      {props.items.map((record) => {
        const notifyLabel = record.config.notifyInvitee === false ? "Silent" : "Notify";
        return (
          <li className="alcalen-record-row" key={record.id}>
            <div>
              <strong>{record.name}</strong>{" "}
              <span>
                ({record.status}, v{record.version})
              </span>
              <p>
                Strategy: {String(record.config.fallbackStrategy ?? "round_robin")} | Lead Time:{" "}
                {String(record.config.leadTimeHours ?? 24)}h | Invitee: {notifyLabel}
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

function OooAutoReassignHandoffCrudPanel(props: OooAutoReassignHandoffCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useOooAutoReassignHandoffCrud(
    props.auth
  );

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R19-F73 OOO Auto-Reassign Handoff"
      className="alcalen-crud-panel"
      data-endpoint={OOO_AUTO_REASSIGN_HANDOFF_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R19-F73: OOO Auto-Reassign Handoff"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          OOO auto-reassign handoff healthy
        </p>
      )}
      <OooAutoReassignHandoffForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <OooAutoReassignHandoffList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { OOO_AUTO_REASSIGN_HANDOFF_ENDPOINT, OooAutoReassignHandoffCrudPanel };
export type { OooAutoReassignHandoffCrudPanelProps };
