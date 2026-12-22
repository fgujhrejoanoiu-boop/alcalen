"use client";

import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import type { Batch4AuthConfig, Batch4CrudRecord } from "./AlcalenBatch4CrudClient";
import {
  BATCH4_ENDPOINTS,
  createBatch4CrudClient,
  INITIAL_BATCH4_CRUD_STATE,
  reduceBatch4CrudState,
} from "./AlcalenBatch4CrudClient";
import { AlcalenPanelChrome } from "./AlcalenPanelChrome";

const STORAGE_PARTITION_ENDPOINT = BATCH4_ENDPOINTS.f17;

interface StoragePartitionCrudPanelProps {
  auth: Batch4AuthConfig;
}

interface StoragePartitionDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  partitionStrategy: string;
  retentionDays: string;
  archiveBucket: string;
}

const EMPTY_DRAFT: StoragePartitionDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  partitionStrategy: "monthly-range",
  retentionDays: "90",
  archiveBucket: "s3://alcalen-cold-archive",
};

function draftFromRecord(record: Batch4CrudRecord): StoragePartitionDraft {
  const partitionStrategy =
    typeof record.config.partitionStrategy === "string"
      ? record.config.partitionStrategy
      : EMPTY_DRAFT.partitionStrategy;
  const retentionDays =
    typeof record.config.retentionDays === "number"
      ? String(record.config.retentionDays)
      : EMPTY_DRAFT.retentionDays;
  const archiveBucket =
    typeof record.config.archiveBucket === "string" ? record.config.archiveBucket : EMPTY_DRAFT.archiveBucket;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    partitionStrategy,
    retentionDays,
    archiveBucket,
  };
}

function buildPartitionConfig(draft: StoragePartitionDraft): Record<string, unknown> {
  return {
    partitionStrategy: draft.partitionStrategy,
    retentionDays: Number(draft.retentionDays) || 90,
    archiveBucket: draft.archiveBucket.trim() || EMPTY_DRAFT.archiveBucket,
  };
}

function useStoragePartitionCrud(auth: Batch4AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch4CrudState, INITIAL_BATCH4_CRUD_STATE);
  const [draft, setDraft] = useState<StoragePartitionDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch4CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f17");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load storage partition policies.";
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
      const config = buildPartitionConfig(draft);
      try {
        const record = draft.id
          ? await client.update("f17", {
              id: draft.id,
              name: draft.name.trim(),
              status: draft.status,
              config,
              expectedVersion: draft.expectedVersion ?? undefined,
            })
          : await client.create("f17", { name: draft.name.trim(), status: draft.status, config });
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to save storage partition policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch4CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f17", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to delete storage partition policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface StoragePartitionFormProps {
  draft: StoragePartitionDraft;
  mutating: boolean;
  onChange: (next: StoragePartitionDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function StoragePartitionForm(props: StoragePartitionFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  return (
    <form aria-label="Storage Partition Policy Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Policy Name
        <input
          aria-label="Policy Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Bookings Hot-to-Cold Monthly Partition"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Partition Strategy
        <select
          aria-label="Partition Strategy"
          onChange={(event) => onChange({ ...draft, partitionStrategy: event.target.value })}
          value={draft.partitionStrategy}>
          <option value="monthly-range">Monthly Range</option>
          <option value="tenant-hash">Tenant Hash</option>
          <option value="hybrid">Hybrid Range + Hash</option>
        </select>
      </label>
      <label>
        Hot Retention (days)
        <input
          aria-label="Hot Retention in Days"
          min="1"
          onChange={(event) => onChange({ ...draft, retentionDays: event.target.value })}
          step="1"
          type="number"
          value={draft.retentionDays}
        />
      </label>
      <label>
        Archive Bucket URI
        <input
          aria-label="Archive Bucket URI"
          onChange={(event) => onChange({ ...draft, archiveBucket: event.target.value })}
          placeholder="s3://alcalen-cold-archive"
          type="text"
          value={draft.archiveBucket}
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
          {draft.id ? "Update Partition Policy" : "Create Partition Policy"}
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

interface StoragePartitionListProps {
  items: Batch4CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch4CrudRecord) => void;
  onDelete: (record: Batch4CrudRecord) => void;
}

function StoragePartitionList(props: StoragePartitionListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading storage partition policies...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No storage partition policies configured yet.</p>;
  }
  return (
    <ul aria-label="Storage Partition Policies" className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong>{" "}
            <span>
              ({record.status}, v{record.version})
            </span>
            <p>
              Strategy: {String(record.config.partitionStrategy ?? "monthly-range")} | Retention:{" "}
              {String(record.config.retentionDays ?? 90)}d | Archive:{" "}
              {String(record.config.archiveBucket ?? "s3://alcalen-cold-archive")}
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

function StoragePartitionCrudPanel(props: StoragePartitionCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useStoragePartitionCrud(
    props.auth
  );

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F17 Postgres and Object-Store Partitioning"
      className="alcalen-crud-panel"
      data-endpoint={STORAGE_PARTITION_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F17: Postgres & Object-Store Partitioning"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Partition scheduler healthy
        </p>
      )}
      <StoragePartitionForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <StoragePartitionList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { STORAGE_PARTITION_ENDPOINT, StoragePartitionCrudPanel };
export type { StoragePartitionCrudPanelProps };
