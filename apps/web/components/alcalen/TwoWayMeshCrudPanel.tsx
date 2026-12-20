"use client";

import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useReducer, useState } from "react";
import type { AlcalenCrudRecord } from "./AlcalenBatch2CrudClient";
import {
  deleteCrudRecord,
  fetchCrudList,
  INITIAL_CRUD_STATE,
  mutateCrudRecord,
  reduceCrudState,
} from "./AlcalenBatch2CrudClient";
import { AlcalenPanelChrome } from "./AlcalenPanelChrome";

const TWO_WAY_MESH_ENDPOINT = "/api/v2/alcalen/two-way-google-outlook-caldav-mesh";

interface TwoWayMeshCrudPanelProps {
  authToken?: string;
}

interface MeshDraft {
  id: string | null;
  name: string;
  status: string;
  provider: string;
  syncDirection: string;
  conflictPolicy: string;
}

const EMPTY_DRAFT: MeshDraft = {
  id: null,
  name: "",
  status: "active",
  provider: "google",
  syncDirection: "two-way",
  conflictPolicy: "latest-wins",
};

function draftFromRecord(record: AlcalenCrudRecord): MeshDraft {
  const provider = typeof record.config.provider === "string" ? record.config.provider : EMPTY_DRAFT.provider;
  const syncDirection =
    typeof record.config.syncDirection === "string" ? record.config.syncDirection : EMPTY_DRAFT.syncDirection;
  const conflictPolicy =
    typeof record.config.conflictPolicy === "string"
      ? record.config.conflictPolicy
      : EMPTY_DRAFT.conflictPolicy;
  return {
    id: record.id,
    name: record.name,
    status: record.status,
    provider,
    syncDirection,
    conflictPolicy,
  };
}

function useTwoWayMeshCrud(authToken?: string) {
  const [state, dispatch] = useReducer(reduceCrudState, INITIAL_CRUD_STATE);
  const [draft, setDraft] = useState<MeshDraft>(EMPTY_DRAFT);

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await fetchCrudList(TWO_WAY_MESH_ENDPOINT, authToken);
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load calendar mesh links.";
      dispatch({ type: "LOAD_ERROR", message });
    }
  }, [authToken]);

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
      try {
        const record = await mutateCrudRecord(
          TWO_WAY_MESH_ENDPOINT,
          {
            id: draft.id ?? undefined,
            name: draft.name.trim(),
            status: draft.status,
            config: {
              provider: draft.provider,
              syncDirection: draft.syncDirection,
              conflictPolicy: draft.conflictPolicy,
            },
          },
          authToken
        );
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to save calendar mesh link.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [authToken, draft]
  );

  const handleDelete = useCallback(
    async (id: string) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await deleteCrudRecord(TWO_WAY_MESH_ENDPOINT, id, authToken);
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id });
        if (draft.id === id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to delete calendar mesh link.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [authToken, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface MeshFormProps {
  draft: MeshDraft;
  mutating: boolean;
  onChange: (next: MeshDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function MeshForm(props: MeshFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  return (
    <form className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Mesh Connector Name
        <input
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Primary Google + Outlook Mesh"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Provider
        <select
          onChange={(event) => onChange({ ...draft, provider: event.target.value })}
          value={draft.provider}>
          <option value="google">Google Calendar</option>
          <option value="outlook">Microsoft Outlook</option>
          <option value="caldav">CalDAV</option>
        </select>
      </label>
      <label>
        Sync Direction
        <select
          onChange={(event) => onChange({ ...draft, syncDirection: event.target.value })}
          value={draft.syncDirection}>
          <option value="two-way">Two-Way</option>
          <option value="inbound">Inbound Only</option>
          <option value="outbound">Outbound Only</option>
        </select>
      </label>
      <label>
        Conflict Policy
        <select
          onChange={(event) => onChange({ ...draft, conflictPolicy: event.target.value })}
          value={draft.conflictPolicy}>
          <option value="latest-wins">Latest Wins</option>
          <option value="source-wins">Source Wins</option>
          <option value="manual-review">Manual Review</option>
        </select>
      </label>
      <label>
        Status
        <select onChange={(event) => onChange({ ...draft, status: event.target.value })} value={draft.status}>
          <option value="active">Active</option>
          <option value="paused">Paused</option>
          <option value="draft">Draft</option>
        </select>
      </label>
      <div className="alcalen-form-actions">
        <button disabled={mutating} type="submit">
          {draft.id ? "Update Mesh Link" : "Create Mesh Link"}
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

interface MeshListProps {
  items: AlcalenCrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: AlcalenCrudRecord) => void;
  onDelete: (id: string) => void;
}

function MeshList(props: MeshListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p>Loading two-way calendar mesh links...</p>;
  }
  if (props.items.length === 0) {
    return <p>No calendar mesh connectors configured yet.</p>;
  }
  return (
    <ul className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong> <span>({record.status})</span>
            <p>
              {String(record.config.provider ?? "google")} ·{" "}
              {String(record.config.syncDirection ?? "two-way")} ·{" "}
              {String(record.config.conflictPolicy ?? "latest-wins")}
            </p>
          </div>
          <div className="alcalen-row-actions">
            <button disabled={props.mutating} onClick={() => props.onEdit(record)} type="button">
              Edit
            </button>
            <button disabled={props.mutating} onClick={() => props.onDelete(record.id)} type="button">
              Delete
            </button>
          </div>
        </li>
      ))}
    </ul>
  );
}

function TwoWayMeshCrudPanel(props: TwoWayMeshCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useTwoWayMeshCrud(
    props.authToken
  );

  return (
    <section className="alcalen-crud-panel" data-endpoint={TWO_WAY_MESH_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F08: Two-Way Google / Outlook / CalDAV Mesh"
      />
      <MeshForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <MeshList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(id) => void handleDelete(id)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { TWO_WAY_MESH_ENDPOINT, TwoWayMeshCrudPanel };
export type { TwoWayMeshCrudPanelProps };
