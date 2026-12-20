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

const PLATFORM_INTEGRATION_ENDPOINT = BATCH8_ENDPOINTS.f40;

interface PlatformIntegrationCrudPanelProps {
  auth: Batch8AuthConfig;
}

interface PlatformIntegrationDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  providerType: string;
  webhookUrl: string;
  retryBudget: string;
}

const EMPTY_DRAFT: PlatformIntegrationDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  providerType: "github",
  webhookUrl: "https://hooks.alcalen.example/v2/events",
  retryBudget: "3",
};

function draftFromRecord(record: Batch8CrudRecord): PlatformIntegrationDraft {
  const providerType =
    typeof record.config.providerType === "string" ? record.config.providerType : EMPTY_DRAFT.providerType;
  const webhookUrl =
    typeof record.config.webhookUrl === "string" ? record.config.webhookUrl : EMPTY_DRAFT.webhookUrl;
  const retryBudget =
    typeof record.config.retryBudget === "number" || typeof record.config.retryBudget === "string"
      ? String(record.config.retryBudget)
      : EMPTY_DRAFT.retryBudget;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    providerType,
    webhookUrl,
    retryBudget,
  };
}

function buildPlatformIntegrationConfig(draft: PlatformIntegrationDraft): Record<string, unknown> {
  const parsedBudget = Number(draft.retryBudget);
  const retryBudget = Number.isFinite(parsedBudget) && parsedBudget >= 0 ? parsedBudget : 3;
  return {
    providerType: draft.providerType.trim() || "github",
    webhookUrl: draft.webhookUrl.trim() || "https://hooks.alcalen.example/v2/events",
    retryBudget,
  };
}

function usePlatformIntegrationCrud(auth: Batch8AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch8CrudState, INITIAL_BATCH8_CRUD_STATE);
  const [draft, setDraft] = useState<PlatformIntegrationDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch8CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f40");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load platform integrations.";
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
      const config = buildPlatformIntegrationConfig(draft);
      try {
        const record = draft.id
          ? await client.update("f40", {
              id: draft.id,
              name: draft.name.trim(),
              status: draft.status,
              config,
              expectedVersion: draft.expectedVersion ?? undefined,
            })
          : await client.create("f40", { name: draft.name.trim(), status: draft.status, config });
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to save platform integration.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch8CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f40", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to delete platform integration.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface PlatformIntegrationFormProps {
  draft: PlatformIntegrationDraft;
  mutating: boolean;
  onChange: (next: PlatformIntegrationDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function PlatformIntegrationForm(props: PlatformIntegrationFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  return (
    <form aria-label="Platform Integration Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Integration Name
        <input
          aria-label="Integration Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="GitHub Actions Bridge"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Provider Type
        <select
          aria-label="Provider Type"
          onChange={(event) => onChange({ ...draft, providerType: event.target.value })}
          value={draft.providerType}>
          <option value="github">GitHub</option>
          <option value="slack">Slack</option>
          <option value="jira">Jira</option>
          <option value="webhook-generic">Generic Webhook</option>
        </select>
      </label>
      <label>
        Webhook URL
        <input
          aria-label="Webhook URL"
          onChange={(event) => onChange({ ...draft, webhookUrl: event.target.value })}
          placeholder="https://hooks.alcalen.example/v2/events"
          type="text"
          value={draft.webhookUrl}
        />
      </label>
      <label>
        Retry Budget
        <input
          aria-label="Retry Budget"
          onChange={(event) => onChange({ ...draft, retryBudget: event.target.value })}
          placeholder="3"
          type="text"
          value={draft.retryBudget}
        />
      </label>
      <label>
        Status
        <select
          aria-label="Integration Status"
          onChange={(event) => onChange({ ...draft, status: event.target.value })}
          value={draft.status}>
          <option value="active">Active</option>
          <option value="paused">Paused</option>
          <option value="draft">Draft</option>
        </select>
      </label>
      <div className="alcalen-form-actions">
        <button disabled={mutating} type="submit">
          {draft.id ? "Update Integration" : "Create Integration"}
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

interface PlatformIntegrationListProps {
  items: Batch8CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch8CrudRecord) => void;
  onDelete: (record: Batch8CrudRecord) => void;
}

function PlatformIntegrationList(props: PlatformIntegrationListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading platform integrations...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No platform integrations configured yet.</p>;
  }
  return (
    <ul aria-label="Platform Integrations" className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong>{" "}
            <span>
              ({record.status}, v{record.version})
            </span>
            <p>
              Provider: {String(record.config.providerType ?? "github")} | Webhook:{" "}
              {String(record.config.webhookUrl ?? "https://hooks.alcalen.example/v2/events")} | Retries:{" "}
              {String(record.config.retryBudget ?? 3)}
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

function PlatformIntegrationCrudPanel(props: PlatformIntegrationCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = usePlatformIntegrationCrud(
    props.auth
  );

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F40 Platform Integrations"
      className="alcalen-crud-panel"
      data-endpoint={PLATFORM_INTEGRATION_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F40: Platform Integrations"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Platform integration hub healthy
        </p>
      )}
      <PlatformIntegrationForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <PlatformIntegrationList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { PLATFORM_INTEGRATION_ENDPOINT, PlatformIntegrationCrudPanel };
export type { PlatformIntegrationCrudPanelProps };
