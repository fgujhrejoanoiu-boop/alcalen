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

const REGIONAL_DATA_RESIDENCY_ENDPOINT = BATCH15_ENDPOINTS.f71;

interface RegionalDataResidencyCrudPanelProps {
  auth: Batch15AuthConfig;
}

interface RegionalDataResidencyDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  dataRegion: string;
  retentionDays: number;
  strictSovereignty: boolean;
}

const EMPTY_DRAFT: RegionalDataResidencyDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  dataRegion: "eu-central-1",
  retentionDays: 365,
  strictSovereignty: true,
};

function draftFromRecord(record: Batch15CrudRecord): RegionalDataResidencyDraft {
  const dataRegion =
    typeof record.config.dataRegion === "string" ? record.config.dataRegion : EMPTY_DRAFT.dataRegion;
  const retentionDays =
    typeof record.config.retentionDays === "number" && Number.isFinite(record.config.retentionDays)
      ? record.config.retentionDays
      : EMPTY_DRAFT.retentionDays;
  const strictSovereignty =
    typeof record.config.strictSovereignty === "boolean"
      ? record.config.strictSovereignty
      : EMPTY_DRAFT.strictSovereignty;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    dataRegion,
    retentionDays,
    strictSovereignty,
  };
}

function buildRegionalDataResidencyConfig(draft: RegionalDataResidencyDraft): Record<string, unknown> {
  return {
    dataRegion: draft.dataRegion.trim() || "eu-central-1",
    retentionDays: Math.max(1, Math.round(draft.retentionDays)),
    strictSovereignty: draft.strictSovereignty,
  };
}

function useRegionalDataResidencyCrud(auth: Batch15AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch15CrudState, INITIAL_BATCH15_CRUD_STATE);
  const [draft, setDraft] = useState<RegionalDataResidencyDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch15CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f71");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to load regional data residency policies.";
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
      const config = buildRegionalDataResidencyConfig(draft);
      try {
        let record: Batch15CrudRecord;
        if (draft.id) {
          record = await client.update("f71", {
            id: draft.id,
            name: draft.name.trim(),
            status: draft.status,
            config,
            expectedVersion: draft.expectedVersion ?? undefined,
          });
        } else {
          record = await client.create("f71", {
            name: draft.name.trim(),
            status: draft.status,
            config,
          });
        }
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to save regional data residency policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch15CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f71", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to delete regional data residency policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface RegionalDataResidencyFormProps {
  draft: RegionalDataResidencyDraft;
  mutating: boolean;
  onChange: (next: RegionalDataResidencyDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function RegionalDataResidencyForm(props: RegionalDataResidencyFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  const submitLabel = draft.id ? "Update Residency Policy" : "Create Residency Policy";
  return (
    <form aria-label="Regional Data Residency Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Policy Name
        <input
          aria-label="Residency Policy Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="EU GDPR Primary Residency"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Data Region
        <select
          aria-label="Data Region"
          onChange={(event) => onChange({ ...draft, dataRegion: event.target.value })}
          value={draft.dataRegion}>
          <option value="eu-central-1">eu-central-1</option>
          <option value="eu-sovereign-de-1">eu-sovereign-de-1</option>
          <option value="us-east-1">us-east-1</option>
          <option value="ap-south-1">ap-south-1</option>
        </select>
      </label>
      <label>
        Retention Days
        <input
          aria-label="Retention Days"
          min={1}
          onChange={(event) => onChange({ ...draft, retentionDays: Number(event.target.value) || 1 })}
          type="number"
          value={draft.retentionDays}
        />
      </label>
      <label>
        <input
          aria-label="Strict Sovereignty"
          checked={draft.strictSovereignty}
          onChange={(event) => onChange({ ...draft, strictSovereignty: event.target.checked })}
          type="checkbox"
        />
        Strict Sovereignty
      </label>
      <label>
        Status
        <select
          aria-label="Data Residency Status"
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

interface RegionalDataResidencyListProps {
  items: Batch15CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch15CrudRecord) => void;
  onDelete: (record: Batch15CrudRecord) => void;
}

function RegionalDataResidencyList(props: RegionalDataResidencyListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading regional data residency policies...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No regional data residency policies configured yet.</p>;
  }
  return (
    <ul aria-label="Regional Data Residency Policies" className="alcalen-record-list">
      {props.items.map((record) => {
        const sovereigntyLabel = record.config.strictSovereignty === false ? "Flexible" : "Strict";
        return (
          <li className="alcalen-record-row" key={record.id}>
            <div>
              <strong>{record.name}</strong>{" "}
              <span>
                ({record.status}, v{record.version})
              </span>
              <p>
                Region: {String(record.config.dataRegion ?? "eu-central-1")} | Retention:{" "}
                {String(record.config.retentionDays ?? 365)}d | Sovereignty: {sovereigntyLabel}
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

function RegionalDataResidencyCrudPanel(props: RegionalDataResidencyCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useRegionalDataResidencyCrud(
    props.auth
  );

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R19-F71 Regional Data Residency"
      className="alcalen-crud-panel"
      data-endpoint={REGIONAL_DATA_RESIDENCY_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R19-F71: Regional Data Residency"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Regional data residency healthy
        </p>
      )}
      <RegionalDataResidencyForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <RegionalDataResidencyList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { REGIONAL_DATA_RESIDENCY_ENDPOINT, RegionalDataResidencyCrudPanel };
export type { RegionalDataResidencyCrudPanelProps };
