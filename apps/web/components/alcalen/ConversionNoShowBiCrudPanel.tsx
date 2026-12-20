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

const CONVERSION_NOSHOW_BI_ENDPOINT = BATCH14_ENDPOINTS.f68;

interface ConversionNoShowBiCrudPanelProps {
  auth: Batch14AuthConfig;
}

interface ConversionNoShowBiDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  windowDays: number;
  noShowThresholdPct: number;
  includeFunnelCohorts: boolean;
}

const EMPTY_DRAFT: ConversionNoShowBiDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  windowDays: 30,
  noShowThresholdPct: 12,
  includeFunnelCohorts: true,
};

function draftFromRecord(record: Batch14CrudRecord): ConversionNoShowBiDraft {
  const windowDays =
    typeof record.config.windowDays === "number" && Number.isFinite(record.config.windowDays)
      ? record.config.windowDays
      : EMPTY_DRAFT.windowDays;
  const noShowThresholdPct =
    typeof record.config.noShowThresholdPct === "number" && Number.isFinite(record.config.noShowThresholdPct)
      ? record.config.noShowThresholdPct
      : EMPTY_DRAFT.noShowThresholdPct;
  const includeFunnelCohorts =
    typeof record.config.includeFunnelCohorts === "boolean"
      ? record.config.includeFunnelCohorts
      : EMPTY_DRAFT.includeFunnelCohorts;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    windowDays,
    noShowThresholdPct,
    includeFunnelCohorts,
  };
}

function buildConversionNoShowBiConfig(draft: ConversionNoShowBiDraft): Record<string, unknown> {
  return {
    windowDays: Math.max(1, Math.round(draft.windowDays)),
    noShowThresholdPct: Math.min(100, Math.max(0, Math.round(draft.noShowThresholdPct))),
    includeFunnelCohorts: draft.includeFunnelCohorts,
  };
}

function useConversionNoShowBiCrud(auth: Batch14AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch14CrudState, INITIAL_BATCH14_CRUD_STATE);
  const [draft, setDraft] = useState<ConversionNoShowBiDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch14CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f68");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to load conversion and no-show BI policies.";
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
      const config = buildConversionNoShowBiConfig(draft);
      try {
        let record: Batch14CrudRecord;
        if (draft.id) {
          record = await client.update("f68", {
            id: draft.id,
            name: draft.name.trim(),
            status: draft.status,
            config,
            expectedVersion: draft.expectedVersion ?? undefined,
          });
        } else {
          record = await client.create("f68", {
            name: draft.name.trim(),
            status: draft.status,
            config,
          });
        }
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to save conversion and no-show BI policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch14CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f68", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to delete conversion and no-show BI policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface ConversionNoShowBiFormProps {
  draft: ConversionNoShowBiDraft;
  mutating: boolean;
  onChange: (next: ConversionNoShowBiDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function ConversionNoShowBiForm(props: ConversionNoShowBiFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  const submitLabel = draft.id ? "Update BI Policy" : "Create BI Policy";
  return (
    <form aria-label="Conversion No-Show BI Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        BI Policy Name
        <input
          aria-label="BI Policy Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Enterprise Demo No-Show Tracker"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Window Days
        <input
          aria-label="Window Days"
          min={1}
          onChange={(event) => onChange({ ...draft, windowDays: Number(event.target.value) || 1 })}
          type="number"
          value={draft.windowDays}
        />
      </label>
      <label>
        No-Show Threshold (%)
        <input
          aria-label="No-Show Threshold (%)"
          max={100}
          min={0}
          onChange={(event) => onChange({ ...draft, noShowThresholdPct: Number(event.target.value) || 0 })}
          type="number"
          value={draft.noShowThresholdPct}
        />
      </label>
      <label>
        <input
          aria-label="Include Funnel Cohorts"
          checked={draft.includeFunnelCohorts}
          onChange={(event) => onChange({ ...draft, includeFunnelCohorts: event.target.checked })}
          type="checkbox"
        />
        Include Funnel Cohorts
      </label>
      <label>
        Status
        <select
          aria-label="Conversion No-Show BI Status"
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

interface ConversionNoShowBiListProps {
  items: Batch14CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch14CrudRecord) => void;
  onDelete: (record: Batch14CrudRecord) => void;
}

function ConversionNoShowBiList(props: ConversionNoShowBiListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading conversion and no-show BI policies...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No conversion and no-show BI policies configured yet.</p>;
  }
  return (
    <ul aria-label="Conversion No-Show BI Policies" className="alcalen-record-list">
      {props.items.map((record) => {
        const cohortLabel = record.config.includeFunnelCohorts === false ? "Aggregate" : "Cohorts";
        return (
          <li className="alcalen-record-row" key={record.id}>
            <div>
              <strong>{record.name}</strong>{" "}
              <span>
                ({record.status}, v{record.version})
              </span>
              <p>
                Window: {String(record.config.windowDays ?? 30)}d | Threshold:{" "}
                {String(record.config.noShowThresholdPct ?? 12)}% | Mode: {cohortLabel}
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

function ConversionNoShowBiCrudPanel(props: ConversionNoShowBiCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useConversionNoShowBiCrud(
    props.auth
  );

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R19-F68 Conversion & No-Show BI"
      className="alcalen-crud-panel"
      data-endpoint={CONVERSION_NOSHOW_BI_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R19-F68: Conversion & No-Show BI"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Conversion and no-show BI healthy
        </p>
      )}
      <ConversionNoShowBiForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <ConversionNoShowBiList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { CONVERSION_NOSHOW_BI_ENDPOINT, ConversionNoShowBiCrudPanel };
export type { ConversionNoShowBiCrudPanelProps };
