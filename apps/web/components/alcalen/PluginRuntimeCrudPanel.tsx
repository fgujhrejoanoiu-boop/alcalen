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

const PLUGIN_RUNTIME_ENDPOINT = BATCH7_ENDPOINTS.f32;

interface PluginRuntimeCrudPanelProps {
  auth: Batch7AuthConfig;
}

interface PluginRuntimeDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  sandboxEngine: string;
  memoryLimitMb: string;
  signaturePolicy: string;
}

const EMPTY_DRAFT: PluginRuntimeDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  sandboxEngine: "wasm-component",
  memoryLimitMb: "128",
  signaturePolicy: "strict-ed25519",
};

function draftFromRecord(record: Batch7CrudRecord): PluginRuntimeDraft {
  const sandboxEngine =
    typeof record.config.sandboxEngine === "string" ? record.config.sandboxEngine : EMPTY_DRAFT.sandboxEngine;
  const memoryLimitMb =
    typeof record.config.memoryLimitMb === "number"
      ? String(record.config.memoryLimitMb)
      : EMPTY_DRAFT.memoryLimitMb;
  const signaturePolicy =
    typeof record.config.signaturePolicy === "string"
      ? record.config.signaturePolicy
      : EMPTY_DRAFT.signaturePolicy;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    sandboxEngine,
    memoryLimitMb,
    signaturePolicy,
  };
}

function buildPluginRuntimeConfig(draft: PluginRuntimeDraft): Record<string, unknown> {
  const memoryLimit = Number.parseInt(draft.memoryLimitMb, 10);
  return {
    sandboxEngine: draft.sandboxEngine.trim() || "wasm-component",
    memoryLimitMb: Number.isFinite(memoryLimit) && memoryLimit > 0 ? memoryLimit : 128,
    signaturePolicy: draft.signaturePolicy.trim() || "strict-ed25519",
  };
}

function usePluginRuntimeCrud(auth: Batch7AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch7CrudState, INITIAL_BATCH7_CRUD_STATE);
  const [draft, setDraft] = useState<PluginRuntimeDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch7CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f32");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load plugin runtime profiles.";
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
      const config = buildPluginRuntimeConfig(draft);
      try {
        const record = draft.id
          ? await client.update("f32", {
              id: draft.id,
              name: draft.name.trim(),
              status: draft.status,
              config,
              expectedVersion: draft.expectedVersion ?? undefined,
            })
          : await client.create("f32", { name: draft.name.trim(), status: draft.status, config });
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to save plugin runtime profile.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch7CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f32", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to delete plugin runtime profile.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface PluginRuntimeFormProps {
  draft: PluginRuntimeDraft;
  mutating: boolean;
  onChange: (next: PluginRuntimeDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function PluginRuntimeForm(props: PluginRuntimeFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  return (
    <form aria-label="Plugin Runtime Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Plugin Profile Name
        <input
          aria-label="Plugin Profile Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Calendar Sync Extension"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Sandbox Engine
        <select
          aria-label="Sandbox Engine"
          onChange={(event) => onChange({ ...draft, sandboxEngine: event.target.value })}
          value={draft.sandboxEngine}>
          <option value="wasm-component">WASM Component</option>
          <option value="v8-isolate">V8 Isolate</option>
          <option value="microvm">MicroVM</option>
        </select>
      </label>
      <label>
        Memory Limit (MB)
        <input
          aria-label="Memory Limit MB"
          min="16"
          onChange={(event) => onChange({ ...draft, memoryLimitMb: event.target.value })}
          type="number"
          value={draft.memoryLimitMb}
        />
      </label>
      <label>
        Signature Policy
        <select
          aria-label="Signature Policy"
          onChange={(event) => onChange({ ...draft, signaturePolicy: event.target.value })}
          value={draft.signaturePolicy}>
          <option value="strict-ed25519">Strict Ed25519</option>
          <option value="tenant-ca">Tenant CA</option>
          <option value="dev-unsigned">Dev Unsigned</option>
        </select>
      </label>
      <label>
        Status
        <select
          aria-label="Plugin Status"
          onChange={(event) => onChange({ ...draft, status: event.target.value })}
          value={draft.status}>
          <option value="active">Active</option>
          <option value="paused">Paused</option>
          <option value="draft">Draft</option>
        </select>
      </label>
      <div className="alcalen-form-actions">
        <button disabled={mutating} type="submit">
          {draft.id ? "Update Plugin Profile" : "Create Plugin Profile"}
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

interface PluginRuntimeListProps {
  items: Batch7CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch7CrudRecord) => void;
  onDelete: (record: Batch7CrudRecord) => void;
}

function PluginRuntimeList(props: PluginRuntimeListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading plugin runtime profiles...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No plugin runtime profiles configured yet.</p>;
  }
  return (
    <ul aria-label="Plugin Runtime Profiles" className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong>{" "}
            <span>
              ({record.status}, v{record.version})
            </span>
            <p>
              Engine: {String(record.config.sandboxEngine ?? "wasm-component")} | Memory:{" "}
              {String(record.config.memoryLimitMb ?? 128)} MB | Signature:{" "}
              {String(record.config.signaturePolicy ?? "strict-ed25519")}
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

function PluginRuntimeCrudPanel(props: PluginRuntimeCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = usePluginRuntimeCrud(
    props.auth
  );

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F32 Plugin Runtime and Sandbox Marketplace"
      className="alcalen-crud-panel"
      data-endpoint={PLUGIN_RUNTIME_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F32: Plugin Runtime & Sandbox"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Plugin runtime control plane healthy
        </p>
      )}
      <PluginRuntimeForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <PluginRuntimeList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { PLUGIN_RUNTIME_ENDPOINT, PluginRuntimeCrudPanel };
export type { PluginRuntimeCrudPanelProps };
