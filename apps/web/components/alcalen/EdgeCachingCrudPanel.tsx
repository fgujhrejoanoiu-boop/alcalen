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

const EDGE_CACHING_ENDPOINT = BATCH5_ENDPOINTS.f21;

interface EdgeCachingCrudPanelProps {
  auth: Batch5AuthConfig;
}

interface EdgeCachingDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  cacheLayer: string;
  ttlSeconds: string;
  staleWhileRevalidate: string;
}

const EMPTY_DRAFT: EdgeCachingDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  cacheLayer: "cdn-edge",
  ttlSeconds: "60",
  staleWhileRevalidate: "30",
};

function draftFromRecord(record: Batch5CrudRecord): EdgeCachingDraft {
  const cacheLayer =
    typeof record.config.cacheLayer === "string" ? record.config.cacheLayer : EMPTY_DRAFT.cacheLayer;
  const ttlSeconds =
    typeof record.config.ttlSeconds === "number" ? String(record.config.ttlSeconds) : EMPTY_DRAFT.ttlSeconds;
  const staleWhileRevalidate =
    typeof record.config.staleWhileRevalidate === "number"
      ? String(record.config.staleWhileRevalidate)
      : EMPTY_DRAFT.staleWhileRevalidate;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    cacheLayer,
    ttlSeconds,
    staleWhileRevalidate,
  };
}

function buildEdgeCachingConfig(draft: EdgeCachingDraft): Record<string, unknown> {
  const ttl = Number.parseInt(draft.ttlSeconds, 10);
  const swr = Number.parseInt(draft.staleWhileRevalidate, 10);
  return {
    cacheLayer: draft.cacheLayer.trim() || "cdn-edge",
    ttlSeconds: Number.isFinite(ttl) && ttl >= 0 ? ttl : 60,
    staleWhileRevalidate: Number.isFinite(swr) && swr >= 0 ? swr : 30,
  };
}

function useEdgeCachingCrud(auth: Batch5AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch5CrudState, INITIAL_BATCH5_CRUD_STATE);
  const [draft, setDraft] = useState<EdgeCachingDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch5CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f21");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load edge caching policies.";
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
      const config = buildEdgeCachingConfig(draft);
      try {
        const record = draft.id
          ? await client.update("f21", {
              id: draft.id,
              name: draft.name.trim(),
              status: draft.status,
              config,
              expectedVersion: draft.expectedVersion ?? undefined,
            })
          : await client.create("f21", { name: draft.name.trim(), status: draft.status, config });
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to save edge caching policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch5CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f21", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to delete edge caching policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface EdgeCachingFormProps {
  draft: EdgeCachingDraft;
  mutating: boolean;
  onChange: (next: EdgeCachingDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function EdgeCachingForm(props: EdgeCachingFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  return (
    <form aria-label="Edge Caching Policy Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Policy Name
        <input
          aria-label="Policy Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Public Schedule Edge Cache"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Cache Layer
        <select
          aria-label="Cache Layer"
          onChange={(event) => onChange({ ...draft, cacheLayer: event.target.value })}
          value={draft.cacheLayer}>
          <option value="cdn-edge">CDN Edge</option>
          <option value="regional-pop">Regional PoP</option>
          <option value="origin-shield">Origin Shield</option>
        </select>
      </label>
      <label>
        TTL (seconds)
        <input
          aria-label="TTL Seconds"
          min="0"
          onChange={(event) => onChange({ ...draft, ttlSeconds: event.target.value })}
          type="number"
          value={draft.ttlSeconds}
        />
      </label>
      <label>
        Stale-While-Revalidate (seconds)
        <input
          aria-label="Stale While Revalidate Seconds"
          min="0"
          onChange={(event) => onChange({ ...draft, staleWhileRevalidate: event.target.value })}
          type="number"
          value={draft.staleWhileRevalidate}
        />
      </label>
      <label>
        Status
        <select
          aria-label="Policy Status"
          onChange={(event) => onChange({ ...draft, status: event.target.value })}
          value={draft.status}>
          <option value="active">Active</option>
          <option value="paused">Paused</option>
          <option value="draft">Draft</option>
        </select>
      </label>
      <div className="alcalen-form-actions">
        <button disabled={mutating} type="submit">
          {draft.id ? "Update Cache Policy" : "Create Cache Policy"}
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

interface EdgeCachingListProps {
  items: Batch5CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch5CrudRecord) => void;
  onDelete: (record: Batch5CrudRecord) => void;
}

function EdgeCachingList(props: EdgeCachingListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading edge caching policies...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No edge caching policies configured yet.</p>;
  }
  return (
    <ul aria-label="Edge Caching Policies" className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong>{" "}
            <span>
              ({record.status}, v{record.version})
            </span>
            <p>
              Layer: {String(record.config.cacheLayer ?? "cdn-edge")} | TTL:{" "}
              {String(record.config.ttlSeconds ?? 60)}s | SWR:{" "}
              {String(record.config.staleWhileRevalidate ?? 30)}s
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

function EdgeCachingCrudPanel(props: EdgeCachingCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useEdgeCachingCrud(props.auth);

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F21 Edge Caching and Latency Optimization"
      className="alcalen-crud-panel"
      data-endpoint={EDGE_CACHING_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F21: Edge Caching & Latency Optimization"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Edge cache control plane healthy
        </p>
      )}
      <EdgeCachingForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <EdgeCachingList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { EDGE_CACHING_ENDPOINT, EdgeCachingCrudPanel };
export type { EdgeCachingCrudPanelProps };
