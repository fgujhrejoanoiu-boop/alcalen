"use client";

import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import type { Batch8AuthConfig, Batch8CrudRecord } from "./AlcalenBatch8CrudClient";
import {
  BATCH8_ENDPOINTS,
  createBatch8CrudClient,
  INITIAL_BATCH8_CRUD_STATE,
  reduceBatch8CrudState,
} from "./AlcalenBatch8CrudClient";
import { AlcalenPanelChrome } from "./AlcalenPanelChrome";

const WEB_SHELL_SESSION_ENDPOINT = BATCH8_ENDPOINTS.f38;

interface WebShellSessionCrudPanelProps {
  auth: Batch8AuthConfig;
}

interface WebShellSessionDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  shellRuntime: string;
  idleTimeoutMinutes: string;
  recordingMode: string;
}

const EMPTY_DRAFT: WebShellSessionDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  shellRuntime: "bash",
  idleTimeoutMinutes: "15",
  recordingMode: "full-audit",
};

function draftFromRecord(record: Batch8CrudRecord): WebShellSessionDraft {
  const shellRuntime =
    typeof record.config.shellRuntime === "string" ? record.config.shellRuntime : EMPTY_DRAFT.shellRuntime;
  const idleTimeoutMinutes =
    typeof record.config.idleTimeoutMinutes === "number" ||
    typeof record.config.idleTimeoutMinutes === "string"
      ? String(record.config.idleTimeoutMinutes)
      : EMPTY_DRAFT.idleTimeoutMinutes;
  const recordingMode =
    typeof record.config.recordingMode === "string" ? record.config.recordingMode : EMPTY_DRAFT.recordingMode;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    shellRuntime,
    idleTimeoutMinutes,
    recordingMode,
  };
}

function buildWebShellSessionConfig(draft: WebShellSessionDraft): Record<string, unknown> {
  const parsedTimeout = Number(draft.idleTimeoutMinutes);
  const idleTimeoutMinutes = Number.isFinite(parsedTimeout) && parsedTimeout > 0 ? parsedTimeout : 15;
  return {
    shellRuntime: draft.shellRuntime.trim() || "bash",
    idleTimeoutMinutes,
    recordingMode: draft.recordingMode.trim() || "full-audit",
  };
}

function useWebShellSessionCrud(auth: Batch8AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch8CrudState, INITIAL_BATCH8_CRUD_STATE);
  const [draft, setDraft] = useState<WebShellSessionDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch8CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f38");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load web shell sessions.";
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
      const config = buildWebShellSessionConfig(draft);
      try {
        const record = draft.id
          ? await client.update("f38", {
              id: draft.id,
              name: draft.name.trim(),
              status: draft.status,
              config,
              expectedVersion: draft.expectedVersion ?? undefined,
            })
          : await client.create("f38", { name: draft.name.trim(), status: draft.status, config });
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to save web shell session.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch8CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f38", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to delete web shell session.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface WebShellSessionFormProps {
  draft: WebShellSessionDraft;
  mutating: boolean;
  onChange: (next: WebShellSessionDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function WebShellSessionForm(props: WebShellSessionFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  return (
    <form aria-label="Web Shell Session Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Session Name
        <input
          aria-label="Session Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Ops Diagnostics Shell"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Shell Runtime
        <select
          aria-label="Shell Runtime"
          onChange={(event) => onChange({ ...draft, shellRuntime: event.target.value })}
          value={draft.shellRuntime}>
          <option value="bash">Bash</option>
          <option value="zsh">Zsh</option>
          <option value="powershell">PowerShell</option>
          <option value="restricted-sh">Restricted Shell</option>
        </select>
      </label>
      <label>
        Idle Timeout (minutes)
        <input
          aria-label="Idle Timeout (minutes)"
          onChange={(event) => onChange({ ...draft, idleTimeoutMinutes: event.target.value })}
          placeholder="15"
          type="text"
          value={draft.idleTimeoutMinutes}
        />
      </label>
      <label>
        Recording Mode
        <select
          aria-label="Recording Mode"
          onChange={(event) => onChange({ ...draft, recordingMode: event.target.value })}
          value={draft.recordingMode}>
          <option value="full-audit">Full Audit</option>
          <option value="metadata-only">Metadata Only</option>
          <option value="disabled">Disabled</option>
        </select>
      </label>
      <label>
        Status
        <select
          aria-label="Session Status"
          onChange={(event) => onChange({ ...draft, status: event.target.value })}
          value={draft.status}>
          <option value="active">Active</option>
          <option value="paused">Paused</option>
          <option value="draft">Draft</option>
        </select>
      </label>
      <div className="alcalen-form-actions">
        <button disabled={mutating} type="submit">
          {draft.id ? "Update Session" : "Create Session"}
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

interface WebShellSessionListProps {
  items: Batch8CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch8CrudRecord) => void;
  onDelete: (record: Batch8CrudRecord) => void;
}

function WebShellSessionList(props: WebShellSessionListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading web shell sessions...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No web shell sessions configured yet.</p>;
  }
  return (
    <ul aria-label="Web Shell Sessions" className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong>{" "}
            <span>
              ({record.status}, v{record.version})
            </span>
            <p>
              Runtime: {String(record.config.shellRuntime ?? "bash")} | Idle:{" "}
              {String(record.config.idleTimeoutMinutes ?? 15)}m | Recording:{" "}
              {String(record.config.recordingMode ?? "full-audit")}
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

function WebShellSessionCrudPanel(props: WebShellSessionCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useWebShellSessionCrud(
    props.auth
  );

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F38 Web Shell Sessions"
      className="alcalen-crud-panel"
      data-endpoint={WEB_SHELL_SESSION_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F38: Web Shell Sessions"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Web shell gateway healthy
        </p>
      )}
      <WebShellSessionForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <WebShellSessionList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { WEB_SHELL_SESSION_ENDPOINT, WebShellSessionCrudPanel };
export type { WebShellSessionCrudPanelProps };
