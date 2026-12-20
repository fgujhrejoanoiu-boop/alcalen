"use client";

import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import type { Batch5AuthConfig, Batch5CrudRecord } from "./AlcalenBatch5CrudClient";
import {
  BATCH5_ENDPOINTS,
  createBatch5CrudClient,
  INITIAL_BATCH5_CRUD_STATE,
  reduceBatch5CrudState,
} from "./AlcalenBatch5CrudClient";
import { AlcalenPanelChrome } from "./AlcalenPanelChrome";

const FEATURE_FLAGS_ENDPOINT = BATCH5_ENDPOINTS.f25;

interface FeatureFlagsCrudPanelProps {
  auth: Batch5AuthConfig;
}

interface FeatureFlagsDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  flagKey: string;
  rolloutPercentage: string;
  targetingMode: string;
}

const EMPTY_DRAFT: FeatureFlagsDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  flagKey: "",
  rolloutPercentage: "10",
  targetingMode: "percentage",
};

function draftFromRecord(record: Batch5CrudRecord): FeatureFlagsDraft {
  const flagKey = typeof record.config.flagKey === "string" ? record.config.flagKey : EMPTY_DRAFT.flagKey;
  const rolloutPercentage =
    typeof record.config.rolloutPercentage === "number"
      ? String(record.config.rolloutPercentage)
      : EMPTY_DRAFT.rolloutPercentage;
  const targetingMode =
    typeof record.config.targetingMode === "string" ? record.config.targetingMode : EMPTY_DRAFT.targetingMode;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    flagKey,
    rolloutPercentage,
    targetingMode,
  };
}

function buildFeatureFlagsConfig(draft: FeatureFlagsDraft): Record<string, unknown> {
  const parsedPct = Number.parseInt(draft.rolloutPercentage, 10);
  const clampedPct = Number.isFinite(parsedPct) ? Math.min(100, Math.max(0, parsedPct)) : 0;
  return {
    flagKey: draft.flagKey.trim() || "feature_flag",
    rolloutPercentage: clampedPct,
    targetingMode: draft.targetingMode.trim() || "percentage",
  };
}

function useFeatureFlagsCrud(auth: Batch5AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch5CrudState, INITIAL_BATCH5_CRUD_STATE);
  const [draft, setDraft] = useState<FeatureFlagsDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch5CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f25");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load feature flags.";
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
      const config = buildFeatureFlagsConfig(draft);
      try {
        const record = draft.id
          ? await client.update("f25", {
              id: draft.id,
              name: draft.name.trim(),
              status: draft.status,
              config,
              expectedVersion: draft.expectedVersion ?? undefined,
            })
          : await client.create("f25", { name: draft.name.trim(), status: draft.status, config });
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to save feature flag.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch5CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f25", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to delete feature flag.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface FeatureFlagsFormProps {
  draft: FeatureFlagsDraft;
  mutating: boolean;
  onChange: (next: FeatureFlagsDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function FeatureFlagsForm(props: FeatureFlagsFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  return (
    <form aria-label="Feature Flag Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Flag Name
        <input
          aria-label="Flag Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="New Booking Composer Rollout"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Flag Key
        <input
          aria-label="Flag Key"
          onChange={(event) => onChange({ ...draft, flagKey: event.target.value })}
          placeholder="booking_composer_v2"
          type="text"
          value={draft.flagKey}
        />
      </label>
      <label>
        Rollout Percentage
        <input
          aria-label="Rollout Percentage"
          max="100"
          min="0"
          onChange={(event) => onChange({ ...draft, rolloutPercentage: event.target.value })}
          type="number"
          value={draft.rolloutPercentage}
        />
      </label>
      <label>
        Targeting Mode
        <select
          aria-label="Targeting Mode"
          onChange={(event) => onChange({ ...draft, targetingMode: event.target.value })}
          value={draft.targetingMode}>
          <option value="percentage">Percentage Cohort</option>
          <option value="tenant-allowlist">Tenant Allowlist</option>
          <option value="ring-canary">Ring Canary</option>
        </select>
      </label>
      <label>
        Status
        <select
          aria-label="Flag Status"
          onChange={(event) => onChange({ ...draft, status: event.target.value })}
          value={draft.status}>
          <option value="active">Active</option>
          <option value="paused">Paused</option>
          <option value="archived">Archived</option>
        </select>
      </label>
      <div className="alcalen-form-actions">
        <button disabled={mutating} type="submit">
          {draft.id ? "Update Feature Flag" : "Create Feature Flag"}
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

interface FeatureFlagsListProps {
  items: Batch5CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch5CrudRecord) => void;
  onDelete: (record: Batch5CrudRecord) => void;
}

function FeatureFlagsList(props: FeatureFlagsListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading feature flags...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No feature flags configured yet.</p>;
  }
  return (
    <ul aria-label="Feature Flags" className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong>{" "}
            <span>
              ({record.status}, v{record.version})
            </span>
            <p>
              Key: {String(record.config.flagKey ?? "feature_flag")} | Rollout:{" "}
              {String(record.config.rolloutPercentage ?? 0)}% | Mode:{" "}
              {String(record.config.targetingMode ?? "percentage")}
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

function FeatureFlagsCrudPanel(props: FeatureFlagsCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useFeatureFlagsCrud(props.auth);

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F25 Feature Flags and Controlled Rollout SDK"
      className="alcalen-crud-panel"
      data-endpoint={FEATURE_FLAGS_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F25: Feature Flags & Controlled Rollout SDK"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Feature flag evaluator healthy
        </p>
      )}
      <FeatureFlagsForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <FeatureFlagsList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { FEATURE_FLAGS_ENDPOINT, FeatureFlagsCrudPanel };
export type { FeatureFlagsCrudPanelProps };
