"use client";

import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import type { Batch13AuthConfig, Batch13CrudRecord } from "./AlcalenBatch13CrudClient";
import {
  BATCH13_ENDPOINTS,
  createBatch13CrudClient,
  INITIAL_BATCH13_CRUD_STATE,
  reduceBatch13CrudState,
} from "./AlcalenBatch13CrudClient";
import { AlcalenPanelChrome } from "./AlcalenPanelChrome";

const REBAC_SUBTEAM_HIERARCHY_ENDPOINT = BATCH13_ENDPOINTS.f62;

interface RebacSubteamHierarchyCrudPanelProps {
  auth: Batch13AuthConfig;
}

interface RebacSubteamHierarchyDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  parentTeamId: string;
  inheritanceMode: string;
  enforceCycleGuard: boolean;
}

const EMPTY_DRAFT: RebacSubteamHierarchyDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  parentTeamId: "team-root-org",
  inheritanceMode: "transitive",
  enforceCycleGuard: true,
};

function draftFromRecord(record: Batch13CrudRecord): RebacSubteamHierarchyDraft {
  const parentTeamId =
    typeof record.config.parentTeamId === "string" ? record.config.parentTeamId : EMPTY_DRAFT.parentTeamId;
  const inheritanceMode =
    typeof record.config.inheritanceMode === "string"
      ? record.config.inheritanceMode
      : EMPTY_DRAFT.inheritanceMode;
  const enforceCycleGuard =
    typeof record.config.enforceCycleGuard === "boolean"
      ? record.config.enforceCycleGuard
      : EMPTY_DRAFT.enforceCycleGuard;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    parentTeamId,
    inheritanceMode,
    enforceCycleGuard,
  };
}

function buildRebacSubteamHierarchyConfig(draft: RebacSubteamHierarchyDraft): Record<string, unknown> {
  return {
    parentTeamId: draft.parentTeamId.trim() || "team-root-org",
    inheritanceMode: draft.inheritanceMode.trim() || "transitive",
    enforceCycleGuard: draft.enforceCycleGuard,
  };
}

function useRebacSubteamHierarchyCrud(auth: Batch13AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch13CrudState, INITIAL_BATCH13_CRUD_STATE);
  const [draft, setDraft] = useState<RebacSubteamHierarchyDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch13CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f62");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to load ReBAC subteam hierarchy policies.";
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
      const config = buildRebacSubteamHierarchyConfig(draft);
      try {
        let record: Batch13CrudRecord;
        if (draft.id) {
          record = await client.update("f62", {
            id: draft.id,
            name: draft.name.trim(),
            status: draft.status,
            config,
            expectedVersion: draft.expectedVersion ?? undefined,
          });
        } else {
          record = await client.create("f62", {
            name: draft.name.trim(),
            status: draft.status,
            config,
          });
        }
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to save ReBAC subteam hierarchy policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch13CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f62", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to delete ReBAC subteam hierarchy policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface RebacSubteamHierarchyFormProps {
  draft: RebacSubteamHierarchyDraft;
  mutating: boolean;
  onChange: (next: RebacSubteamHierarchyDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function RebacSubteamHierarchyForm(props: RebacSubteamHierarchyFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  const submitLabel = draft.id ? "Update Subteam Policy" : "Create Subteam Policy";
  return (
    <form aria-label="ReBAC Subteam Hierarchy Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Subteam Policy Name
        <input
          aria-label="Subteam Policy Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="EMEA Enterprise Sales Subteam"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Parent Team ID
        <input
          aria-label="Parent Team ID"
          onChange={(event) => onChange({ ...draft, parentTeamId: event.target.value })}
          placeholder="team-root-org"
          type="text"
          value={draft.parentTeamId}
        />
      </label>
      <label>
        Inheritance Mode
        <select
          aria-label="Inheritance Mode"
          onChange={(event) => onChange({ ...draft, inheritanceMode: event.target.value })}
          value={draft.inheritanceMode}>
          <option value="transitive">Transitive</option>
          <option value="explicit_only">Explicit Only</option>
          <option value="scoped_delegate">Scoped Delegate</option>
        </select>
      </label>
      <label>
        <input
          aria-label="Enforce Cycle Guard"
          checked={draft.enforceCycleGuard}
          onChange={(event) => onChange({ ...draft, enforceCycleGuard: event.target.checked })}
          type="checkbox"
        />
        Enforce Cycle Guard
      </label>
      <label>
        Status
        <select
          aria-label="Subteam Policy Status"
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

interface RebacSubteamHierarchyListProps {
  items: Batch13CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch13CrudRecord) => void;
  onDelete: (record: Batch13CrudRecord) => void;
}

function RebacSubteamHierarchyList(props: RebacSubteamHierarchyListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading ReBAC subteam hierarchy policies...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No ReBAC subteam hierarchy policies configured yet.</p>;
  }
  return (
    <ul aria-label="ReBAC Subteam Hierarchy Policies" className="alcalen-record-list">
      {props.items.map((record) => {
        const cycleLabel = record.config.enforceCycleGuard === false ? "Disabled" : "Enforced";
        return (
          <li className="alcalen-record-row" key={record.id}>
            <div>
              <strong>{record.name}</strong>{" "}
              <span>
                ({record.status}, v{record.version})
              </span>
              <p>
                Parent: {String(record.config.parentTeamId ?? "team-root-org")} | Mode:{" "}
                {String(record.config.inheritanceMode ?? "transitive")} | Cycle Guard: {cycleLabel}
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

function RebacSubteamHierarchyCrudPanel(props: RebacSubteamHierarchyCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useRebacSubteamHierarchyCrud(
    props.auth
  );

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F62 ReBAC Subteam Hierarchy"
      className="alcalen-crud-panel"
      data-endpoint={REBAC_SUBTEAM_HIERARCHY_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F62: ReBAC Subteam Hierarchy"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          ReBAC subteam hierarchy healthy
        </p>
      )}
      <RebacSubteamHierarchyForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <RebacSubteamHierarchyList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { REBAC_SUBTEAM_HIERARCHY_ENDPOINT, RebacSubteamHierarchyCrudPanel };
export type { RebacSubteamHierarchyCrudPanelProps };
