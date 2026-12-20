"use client";

import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import type { Batch12AuthConfig, Batch12CrudRecord } from "./AlcalenBatch12CrudClient";
import {
  BATCH12_ENDPOINTS,
  createBatch12CrudClient,
  INITIAL_BATCH12_CRUD_STATE,
  reduceBatch12CrudState,
} from "./AlcalenBatch12CrudClient";
import { AlcalenPanelChrome } from "./AlcalenPanelChrome";

const EXEC_DELEGATE_PROXY_ENDPOINT = BATCH12_ENDPOINTS.f60;

interface ExecDelegateProxyCrudPanelProps {
  auth: Batch12AuthConfig;
}

interface ExecDelegateProxyDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  delegateEmail: string;
  scope: string;
  allowBufferOverride: boolean;
}

const EMPTY_DRAFT: ExecDelegateProxyDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  delegateEmail: "ea@alcalen.io",
  scope: "full_calendar",
  allowBufferOverride: false,
};

function draftFromRecord(record: Batch12CrudRecord): ExecDelegateProxyDraft {
  const delegateEmail =
    typeof record.config.delegateEmail === "string" ? record.config.delegateEmail : EMPTY_DRAFT.delegateEmail;
  const scope = typeof record.config.scope === "string" ? record.config.scope : EMPTY_DRAFT.scope;
  const allowBufferOverride =
    typeof record.config.allowBufferOverride === "boolean"
      ? record.config.allowBufferOverride
      : EMPTY_DRAFT.allowBufferOverride;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    delegateEmail,
    scope,
    allowBufferOverride,
  };
}

function buildExecDelegateProxyConfig(draft: ExecDelegateProxyDraft): Record<string, unknown> {
  return {
    delegateEmail: draft.delegateEmail.trim() || "ea@alcalen.io",
    scope: draft.scope.trim() || "full_calendar",
    allowBufferOverride: draft.allowBufferOverride,
  };
}

function useExecDelegateProxyCrud(auth: Batch12AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch12CrudState, INITIAL_BATCH12_CRUD_STATE);
  const [draft, setDraft] = useState<ExecDelegateProxyDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch12CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f60");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to load executive delegate proxy policies.";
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
      const config = buildExecDelegateProxyConfig(draft);
      try {
        let record: Batch12CrudRecord;
        if (draft.id) {
          record = await client.update("f60", {
            id: draft.id,
            name: draft.name.trim(),
            status: draft.status,
            config,
            expectedVersion: draft.expectedVersion ?? undefined,
          });
        } else {
          record = await client.create("f60", {
            name: draft.name.trim(),
            status: draft.status,
            config,
          });
        }
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to save executive delegate proxy policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch12CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f60", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to delete executive delegate proxy policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface ExecDelegateProxyFormProps {
  draft: ExecDelegateProxyDraft;
  mutating: boolean;
  onChange: (next: ExecDelegateProxyDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function ExecDelegateProxyForm(props: ExecDelegateProxyFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  const submitLabel = draft.id ? "Update Delegate Policy" : "Create Delegate Policy";
  return (
    <form aria-label="Executive Delegate Proxy Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Policy Name
        <input
          aria-label="Policy Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="CEO Executive Assistant Proxy"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Delegate Email
        <input
          aria-label="Delegate Email"
          onChange={(event) => onChange({ ...draft, delegateEmail: event.target.value })}
          placeholder="ea@alcalen.io"
          type="text"
          value={draft.delegateEmail}
        />
      </label>
      <label>
        Delegation Scope
        <select
          aria-label="Delegation Scope"
          onChange={(event) => onChange({ ...draft, scope: event.target.value })}
          value={draft.scope}>
          <option value="full_calendar">Full Calendar</option>
          <option value="book_only">Book Only</option>
          <option value="reschedule_only">Reschedule Only</option>
        </select>
      </label>
      <label>
        <input
          aria-label="Allow Buffer Override"
          checked={draft.allowBufferOverride}
          onChange={(event) => onChange({ ...draft, allowBufferOverride: event.target.checked })}
          type="checkbox"
        />
        Allow Buffer Override
      </label>
      <label>
        Status
        <select
          aria-label="Delegate Policy Status"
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

interface ExecDelegateProxyListProps {
  items: Batch12CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch12CrudRecord) => void;
  onDelete: (record: Batch12CrudRecord) => void;
}

function ExecDelegateProxyList(props: ExecDelegateProxyListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading executive delegate proxy policies...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No executive delegate proxy policies configured yet.</p>;
  }
  return (
    <ul aria-label="Executive Delegate Proxy Policies" className="alcalen-record-list">
      {props.items.map((record) => {
        const overrideLabel = record.config.allowBufferOverride === true ? "Allowed" : "Restricted";
        return (
          <li className="alcalen-record-row" key={record.id}>
            <div>
              <strong>{record.name}</strong>{" "}
              <span>
                ({record.status}, v{record.version})
              </span>
              <p>
                Delegate: {String(record.config.delegateEmail ?? "ea@alcalen.io")} | Scope:{" "}
                {String(record.config.scope ?? "full_calendar")} | Buffer Override: {overrideLabel}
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

function ExecDelegateProxyCrudPanel(props: ExecDelegateProxyCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useExecDelegateProxyCrud(
    props.auth
  );

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F60 Executive Delegate & Proxy Scheduling"
      className="alcalen-crud-panel"
      data-endpoint={EXEC_DELEGATE_PROXY_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F60: Executive Delegate & Proxy Scheduling"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Executive delegate proxy healthy
        </p>
      )}
      <ExecDelegateProxyForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <ExecDelegateProxyList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { EXEC_DELEGATE_PROXY_ENDPOINT, ExecDelegateProxyCrudPanel };
export type { ExecDelegateProxyCrudPanelProps };
