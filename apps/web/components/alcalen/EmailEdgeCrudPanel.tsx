"use client";

import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import type { Batch6AuthConfig, Batch6CrudRecord } from "./AlcalenBatch6CrudClient";
import {
  BATCH6_ENDPOINTS,
  createBatch6CrudClient,
  INITIAL_BATCH6_CRUD_STATE,
  reduceBatch6CrudState,
} from "./AlcalenBatch6CrudClient";
import { AlcalenPanelChrome } from "./AlcalenPanelChrome";

const EMAIL_EDGE_ENDPOINT = BATCH6_ENDPOINTS.f26;

interface EmailEdgeCrudPanelProps {
  auth: Batch6AuthConfig;
}

interface EmailEdgeDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  routingTier: string;
  dkimSelector: string;
  rateLimitPerMinute: string;
}

const EMPTY_DRAFT: EmailEdgeDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  routingTier: "edge-relay",
  dkimSelector: "alcalen1",
  rateLimitPerMinute: "120",
};

function draftFromRecord(record: Batch6CrudRecord): EmailEdgeDraft {
  const routingTier =
    typeof record.config.routingTier === "string" ? record.config.routingTier : EMPTY_DRAFT.routingTier;
  const dkimSelector =
    typeof record.config.dkimSelector === "string" ? record.config.dkimSelector : EMPTY_DRAFT.dkimSelector;
  const rateLimitPerMinute =
    typeof record.config.rateLimitPerMinute === "number"
      ? String(record.config.rateLimitPerMinute)
      : EMPTY_DRAFT.rateLimitPerMinute;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    routingTier,
    dkimSelector,
    rateLimitPerMinute,
  };
}

function buildEmailEdgeConfig(draft: EmailEdgeDraft): Record<string, unknown> {
  const rateLimit = Number.parseInt(draft.rateLimitPerMinute, 10);
  return {
    routingTier: draft.routingTier.trim() || "edge-relay",
    dkimSelector: draft.dkimSelector.trim() || "alcalen1",
    rateLimitPerMinute: Number.isFinite(rateLimit) && rateLimit > 0 ? rateLimit : 120,
  };
}

function useEmailEdgeCrud(auth: Batch6AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch6CrudState, INITIAL_BATCH6_CRUD_STATE);
  const [draft, setDraft] = useState<EmailEdgeDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch6CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f26");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load email edge rules.";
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
      const config = buildEmailEdgeConfig(draft);
      try {
        const record = draft.id
          ? await client.update("f26", {
              id: draft.id,
              name: draft.name.trim(),
              status: draft.status,
              config,
              expectedVersion: draft.expectedVersion ?? undefined,
            })
          : await client.create("f26", { name: draft.name.trim(), status: draft.status, config });
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to save email edge rule.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch6CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f26", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to delete email edge rule.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface EmailEdgeFormProps {
  draft: EmailEdgeDraft;
  mutating: boolean;
  onChange: (next: EmailEdgeDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function EmailEdgeForm(props: EmailEdgeFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  return (
    <form aria-label="Email Edge Routing Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Rule Name
        <input
          aria-label="Rule Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Transactional Edge Relay"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Routing Tier
        <select
          aria-label="Routing Tier"
          onChange={(event) => onChange({ ...draft, routingTier: event.target.value })}
          value={draft.routingTier}>
          <option value="edge-relay">Edge Relay</option>
          <option value="regional-mx">Regional MX</option>
          <option value="fallback-smtp">Fallback SMTP</option>
        </select>
      </label>
      <label>
        DKIM Selector
        <input
          aria-label="DKIM Selector"
          onChange={(event) => onChange({ ...draft, dkimSelector: event.target.value })}
          placeholder="alcalen1"
          type="text"
          value={draft.dkimSelector}
        />
      </label>
      <label>
        Rate Limit (per minute)
        <input
          aria-label="Rate Limit Per Minute"
          min="1"
          onChange={(event) => onChange({ ...draft, rateLimitPerMinute: event.target.value })}
          type="number"
          value={draft.rateLimitPerMinute}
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
          {draft.id ? "Update Edge Rule" : "Create Edge Rule"}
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

interface EmailEdgeListProps {
  items: Batch6CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch6CrudRecord) => void;
  onDelete: (record: Batch6CrudRecord) => void;
}

function EmailEdgeList(props: EmailEdgeListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading email edge rules...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No email edge rules configured yet.</p>;
  }
  return (
    <ul aria-label="Email Edge Rules" className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong>{" "}
            <span>
              ({record.status}, v{record.version})
            </span>
            <p>
              Tier: {String(record.config.routingTier ?? "edge-relay")} | DKIM:{" "}
              {String(record.config.dkimSelector ?? "alcalen1")} | Limit:{" "}
              {String(record.config.rateLimitPerMinute ?? 120)}/min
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

function EmailEdgeCrudPanel(props: EmailEdgeCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useEmailEdgeCrud(props.auth);

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F26 Email Edge Routing and Deliverability"
      className="alcalen-crud-panel"
      data-endpoint={EMAIL_EDGE_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F26: Email Edge Routing & Deliverability"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Email edge control plane healthy
        </p>
      )}
      <EmailEdgeForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <EmailEdgeList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { EMAIL_EDGE_ENDPOINT, EmailEdgeCrudPanel };
export type { EmailEdgeCrudPanelProps };
