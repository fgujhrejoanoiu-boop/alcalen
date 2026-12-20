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

const SOVEREIGN_DEPLOY_ENDPOINT = BATCH7_ENDPOINTS.f31;

interface SovereignDeployCrudPanelProps {
  auth: Batch7AuthConfig;
}

interface SovereignDeployDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  residencyRegion: string;
  isolationMode: string;
  kmsKeyAlias: string;
}

const EMPTY_DRAFT: SovereignDeployDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  residencyRegion: "eu-central-1",
  isolationMode: "dedicated-vpc",
  kmsKeyAlias: "alias/alcalen-sovereign-eu",
};

function draftFromRecord(record: Batch7CrudRecord): SovereignDeployDraft {
  const residencyRegion =
    typeof record.config.residencyRegion === "string"
      ? record.config.residencyRegion
      : EMPTY_DRAFT.residencyRegion;
  const isolationMode =
    typeof record.config.isolationMode === "string" ? record.config.isolationMode : EMPTY_DRAFT.isolationMode;
  const kmsKeyAlias =
    typeof record.config.kmsKeyAlias === "string" ? record.config.kmsKeyAlias : EMPTY_DRAFT.kmsKeyAlias;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    residencyRegion,
    isolationMode,
    kmsKeyAlias,
  };
}

function buildSovereignDeployConfig(draft: SovereignDeployDraft): Record<string, unknown> {
  return {
    residencyRegion: draft.residencyRegion.trim() || "eu-central-1",
    isolationMode: draft.isolationMode.trim() || "dedicated-vpc",
    kmsKeyAlias: draft.kmsKeyAlias.trim() || "alias/alcalen-sovereign-eu",
  };
}

function useSovereignDeployCrud(auth: Batch7AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch7CrudState, INITIAL_BATCH7_CRUD_STATE);
  const [draft, setDraft] = useState<SovereignDeployDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch7CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f31");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load sovereign deployments.";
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
      const config = buildSovereignDeployConfig(draft);
      try {
        const record = draft.id
          ? await client.update("f31", {
              id: draft.id,
              name: draft.name.trim(),
              status: draft.status,
              config,
              expectedVersion: draft.expectedVersion ?? undefined,
            })
          : await client.create("f31", { name: draft.name.trim(), status: draft.status, config });
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to save sovereign deployment.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch7CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f31", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to delete sovereign deployment.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface SovereignDeployFormProps {
  draft: SovereignDeployDraft;
  mutating: boolean;
  onChange: (next: SovereignDeployDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function SovereignDeployForm(props: SovereignDeployFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  return (
    <form aria-label="Sovereign Deployment Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Deployment Name
        <input
          aria-label="Deployment Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="EU Sovereign Cluster"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Residency Region
        <select
          aria-label="Residency Region"
          onChange={(event) => onChange({ ...draft, residencyRegion: event.target.value })}
          value={draft.residencyRegion}>
          <option value="eu-central-1">EU Central (Frankfurt)</option>
          <option value="ap-south-1">AP South (Mumbai)</option>
          <option value="us-gov-west-1">US Gov West</option>
          <option value="on-prem">On-Premises</option>
        </select>
      </label>
      <label>
        Isolation Mode
        <select
          aria-label="Isolation Mode"
          onChange={(event) => onChange({ ...draft, isolationMode: event.target.value })}
          value={draft.isolationMode}>
          <option value="dedicated-vpc">Dedicated VPC</option>
          <option value="air-gapped">Air-Gapped</option>
          <option value="hybrid-cell">Hybrid Cell</option>
        </select>
      </label>
      <label>
        KMS Key Alias
        <input
          aria-label="KMS Key Alias"
          onChange={(event) => onChange({ ...draft, kmsKeyAlias: event.target.value })}
          placeholder="alias/alcalen-sovereign-eu"
          type="text"
          value={draft.kmsKeyAlias}
        />
      </label>
      <label>
        Status
        <select
          aria-label="Deployment Status"
          onChange={(event) => onChange({ ...draft, status: event.target.value })}
          value={draft.status}>
          <option value="active">Active</option>
          <option value="paused">Paused</option>
          <option value="draft">Draft</option>
        </select>
      </label>
      <div className="alcalen-form-actions">
        <button disabled={mutating} type="submit">
          {draft.id ? "Update Deployment" : "Create Deployment"}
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

interface SovereignDeployListProps {
  items: Batch7CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch7CrudRecord) => void;
  onDelete: (record: Batch7CrudRecord) => void;
}

function SovereignDeployList(props: SovereignDeployListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading sovereign deployments...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No sovereign deployments configured yet.</p>;
  }
  return (
    <ul aria-label="Sovereign Deployments" className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong>{" "}
            <span>
              ({record.status}, v{record.version})
            </span>
            <p>
              Region: {String(record.config.residencyRegion ?? "eu-central-1")} | Isolation:{" "}
              {String(record.config.isolationMode ?? "dedicated-vpc")} | KMS:{" "}
              {String(record.config.kmsKeyAlias ?? "alias/alcalen-sovereign-eu")}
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

function SovereignDeployCrudPanel(props: SovereignDeployCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useSovereignDeployCrud(
    props.auth
  );

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F31 Sovereign Deployment and Data Residency"
      className="alcalen-crud-panel"
      data-endpoint={SOVEREIGN_DEPLOY_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F31: Sovereign Deployment & Data Residency"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Sovereign deployment control plane healthy
        </p>
      )}
      <SovereignDeployForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <SovereignDeployList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { SOVEREIGN_DEPLOY_ENDPOINT, SovereignDeployCrudPanel };
export type { SovereignDeployCrudPanelProps };
