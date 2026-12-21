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

const EMBEDDED_ANALYTICS_ENDPOINT = BATCH5_ENDPOINTS.f23;

interface EmbeddedAnalyticsCrudPanelProps {
  auth: Batch5AuthConfig;
}

interface EmbeddedAnalyticsDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  dashboardType: string;
  refreshIntervalSeconds: string;
  retentionDays: string;
}

const EMPTY_DRAFT: EmbeddedAnalyticsDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  dashboardType: "executive-kpi",
  refreshIntervalSeconds: "300",
  retentionDays: "90",
};

function draftFromRecord(record: Batch5CrudRecord): EmbeddedAnalyticsDraft {
  const dashboardType =
    typeof record.config.dashboardType === "string" ? record.config.dashboardType : EMPTY_DRAFT.dashboardType;
  const refreshIntervalSeconds =
    typeof record.config.refreshIntervalSeconds === "number"
      ? String(record.config.refreshIntervalSeconds)
      : EMPTY_DRAFT.refreshIntervalSeconds;
  const retentionDays =
    typeof record.config.retentionDays === "number"
      ? String(record.config.retentionDays)
      : EMPTY_DRAFT.retentionDays;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    dashboardType,
    refreshIntervalSeconds,
    retentionDays,
  };
}

function buildEmbeddedAnalyticsConfig(draft: EmbeddedAnalyticsDraft): Record<string, unknown> {
  const refresh = Number.parseInt(draft.refreshIntervalSeconds, 10);
  const retention = Number.parseInt(draft.retentionDays, 10);
  return {
    dashboardType: draft.dashboardType.trim() || "executive-kpi",
    refreshIntervalSeconds: Number.isFinite(refresh) && refresh > 0 ? refresh : 300,
    retentionDays: Number.isFinite(retention) && retention > 0 ? retention : 90,
  };
}

function useEmbeddedAnalyticsCrud(auth: Batch5AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch5CrudState, INITIAL_BATCH5_CRUD_STATE);
  const [draft, setDraft] = useState<EmbeddedAnalyticsDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch5CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f23");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to load embedded analytics dashboards.";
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
      const config = buildEmbeddedAnalyticsConfig(draft);
      try {
        const record = draft.id
          ? await client.update("f23", {
              id: draft.id,
              name: draft.name.trim(),
              status: draft.status,
              config,
              expectedVersion: draft.expectedVersion ?? undefined,
            })
          : await client.create("f23", { name: draft.name.trim(), status: draft.status, config });
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to save embedded analytics dashboard.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch5CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f23", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to delete embedded analytics dashboard.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface EmbeddedAnalyticsFormProps {
  draft: EmbeddedAnalyticsDraft;
  mutating: boolean;
  onChange: (next: EmbeddedAnalyticsDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function EmbeddedAnalyticsForm(props: EmbeddedAnalyticsFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  return (
    <form aria-label="Embedded Analytics Dashboard Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Dashboard Name
        <input
          aria-label="Dashboard Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Executive Booking Velocity"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Dashboard Type
        <select
          aria-label="Dashboard Type"
          onChange={(event) => onChange({ ...draft, dashboardType: event.target.value })}
          value={draft.dashboardType}>
          <option value="executive-kpi">Executive KPI</option>
          <option value="utilization-heatmap">Utilization Heatmap</option>
          <option value="sla-funnel">SLA Funnel</option>
        </select>
      </label>
      <label>
        Refresh Interval (seconds)
        <input
          aria-label="Refresh Interval Seconds"
          min="1"
          onChange={(event) => onChange({ ...draft, refreshIntervalSeconds: event.target.value })}
          type="number"
          value={draft.refreshIntervalSeconds}
        />
      </label>
      <label>
        Retention (days)
        <input
          aria-label="Retention Days"
          min="1"
          onChange={(event) => onChange({ ...draft, retentionDays: event.target.value })}
          type="number"
          value={draft.retentionDays}
        />
      </label>
      <label>
        Status
        <select
          aria-label="Dashboard Status"
          onChange={(event) => onChange({ ...draft, status: event.target.value })}
          value={draft.status}>
          <option value="active">Active</option>
          <option value="paused">Paused</option>
          <option value="draft">Draft</option>
        </select>
      </label>
      <div className="alcalen-form-actions">
        <button disabled={mutating} type="submit">
          {draft.id ? "Update Dashboard" : "Create Dashboard"}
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

interface EmbeddedAnalyticsListProps {
  items: Batch5CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch5CrudRecord) => void;
  onDelete: (record: Batch5CrudRecord) => void;
}

function EmbeddedAnalyticsList(props: EmbeddedAnalyticsListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading embedded analytics dashboards...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No embedded analytics dashboards configured yet.</p>;
  }
  return (
    <ul aria-label="Embedded Analytics Dashboards" className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong>{" "}
            <span>
              ({record.status}, v{record.version})
            </span>
            <p>
              Type: {String(record.config.dashboardType ?? "executive-kpi")} | Refresh:{" "}
              {String(record.config.refreshIntervalSeconds ?? 300)}s | Retention:{" "}
              {String(record.config.retentionDays ?? 90)}d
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

function EmbeddedAnalyticsCrudPanel(props: EmbeddedAnalyticsCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useEmbeddedAnalyticsCrud(
    props.auth
  );

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F23 Embedded Analytics and Executive Dashboards"
      className="alcalen-crud-panel"
      data-endpoint={EMBEDDED_ANALYTICS_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F23: Embedded Analytics & Executive Dashboards"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Analytics query engine healthy
        </p>
      )}
      <EmbeddedAnalyticsForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <EmbeddedAnalyticsList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { EMBEDDED_ANALYTICS_ENDPOINT, EmbeddedAnalyticsCrudPanel };
export type { EmbeddedAnalyticsCrudPanelProps };
