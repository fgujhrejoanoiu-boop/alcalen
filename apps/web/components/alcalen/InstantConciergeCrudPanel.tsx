"use client";

import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import type { Batch9AuthConfig, Batch9CrudRecord } from "./AlcalenBatch9CrudClient";
import {
  BATCH9_ENDPOINTS,
  createBatch9CrudClient,
  INITIAL_BATCH9_CRUD_STATE,
  reduceBatch9CrudState,
} from "./AlcalenBatch9CrudClient";
import { AlcalenPanelChrome } from "./AlcalenPanelChrome";

const INSTANT_CONCIERGE_ENDPOINT = BATCH9_ENDPOINTS.f41;

interface InstantConciergeCrudPanelProps {
  auth: Batch9AuthConfig;
}

interface InstantConciergeDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  channel: string;
  slaSeconds: string;
  fallbackQueue: string;
}

const EMPTY_DRAFT: InstantConciergeDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  channel: "inbound-web",
  slaSeconds: "30",
  fallbackQueue: "general-sdr",
};

function draftFromRecord(record: Batch9CrudRecord): InstantConciergeDraft {
  const channel = typeof record.config.channel === "string" ? record.config.channel : EMPTY_DRAFT.channel;
  const slaSeconds =
    typeof record.config.slaSeconds === "number" || typeof record.config.slaSeconds === "string"
      ? String(record.config.slaSeconds)
      : EMPTY_DRAFT.slaSeconds;
  const fallbackQueue =
    typeof record.config.fallbackQueue === "string" ? record.config.fallbackQueue : EMPTY_DRAFT.fallbackQueue;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    channel,
    slaSeconds,
    fallbackQueue,
  };
}

function buildInstantConciergeConfig(draft: InstantConciergeDraft): Record<string, unknown> {
  const parsedSla = Number(draft.slaSeconds);
  const slaSeconds = Number.isFinite(parsedSla) && parsedSla > 0 ? parsedSla : 30;
  return {
    channel: draft.channel.trim() || "inbound-web",
    slaSeconds,
    fallbackQueue: draft.fallbackQueue.trim() || "general-sdr",
  };
}

function useInstantConciergeCrud(auth: Batch9AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch9CrudState, INITIAL_BATCH9_CRUD_STATE);
  const [draft, setDraft] = useState<InstantConciergeDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch9CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f41");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load instant concierge rules.";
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
      const config = buildInstantConciergeConfig(draft);
      try {
        const record = draft.id
          ? await client.update("f41", {
              id: draft.id,
              name: draft.name.trim(),
              status: draft.status,
              config,
              expectedVersion: draft.expectedVersion ?? undefined,
            })
          : await client.create("f41", { name: draft.name.trim(), status: draft.status, config });
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to save instant concierge rule.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch9CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f41", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to delete instant concierge rule.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface InstantConciergeFormProps {
  draft: InstantConciergeDraft;
  mutating: boolean;
  onChange: (next: InstantConciergeDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function InstantConciergeForm(props: InstantConciergeFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  return (
    <form aria-label="Instant Concierge Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Rule Name
        <input
          aria-label="Rule Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Enterprise Demo Concierge"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Channel
        <select
          aria-label="Channel"
          onChange={(event) => onChange({ ...draft, channel: event.target.value })}
          value={draft.channel}>
          <option value="inbound-web">Inbound Web</option>
          <option value="embed-widget">Embed Widget</option>
          <option value="marketo-form">Marketo Form</option>
          <option value="hubspot-form">HubSpot Form</option>
        </select>
      </label>
      <label>
        SLA (seconds)
        <input
          aria-label="SLA (seconds)"
          onChange={(event) => onChange({ ...draft, slaSeconds: event.target.value })}
          placeholder="30"
          type="text"
          value={draft.slaSeconds}
        />
      </label>
      <label>
        Fallback Queue
        <input
          aria-label="Fallback Queue"
          onChange={(event) => onChange({ ...draft, fallbackQueue: event.target.value })}
          placeholder="general-sdr"
          type="text"
          value={draft.fallbackQueue}
        />
      </label>
      <label>
        Status
        <select
          aria-label="Rule Status"
          onChange={(event) => onChange({ ...draft, status: event.target.value })}
          value={draft.status}>
          <option value="active">Active</option>
          <option value="paused">Paused</option>
          <option value="draft">Draft</option>
        </select>
      </label>
      <div className="alcalen-form-actions">
        <button disabled={mutating} type="submit">
          {draft.id ? "Update Rule" : "Create Rule"}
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

interface InstantConciergeListProps {
  items: Batch9CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch9CrudRecord) => void;
  onDelete: (record: Batch9CrudRecord) => void;
}

function InstantConciergeList(props: InstantConciergeListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading instant concierge rules...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No instant concierge rules configured yet.</p>;
  }
  return (
    <ul aria-label="Instant Concierge Rules" className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong>{" "}
            <span>
              ({record.status}, v{record.version})
            </span>
            <p>
              Channel: {String(record.config.channel ?? "inbound-web")} | SLA:{" "}
              {String(record.config.slaSeconds ?? 30)}s | Fallback:{" "}
              {String(record.config.fallbackQueue ?? "general-sdr")}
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

function InstantConciergeCrudPanel(props: InstantConciergeCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useInstantConciergeCrud(
    props.auth
  );

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F41 Instant Concierge"
      className="alcalen-crud-panel"
      data-endpoint={INSTANT_CONCIERGE_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F41: Instant Concierge"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Instant concierge router healthy
        </p>
      )}
      <InstantConciergeForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <InstantConciergeList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { INSTANT_CONCIERGE_ENDPOINT, InstantConciergeCrudPanel };
export type { InstantConciergeCrudPanelProps };
