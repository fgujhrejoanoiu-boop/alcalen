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

const TERRITORY_ROUTER_ENDPOINT = BATCH9_ENDPOINTS.f42;

interface TerritoryRouterCrudPanelProps {
  auth: Batch9AuthConfig;
}

interface TerritoryRouterDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  regionCode: string;
  matchStrategy: string;
  priority: string;
}

const EMPTY_DRAFT: TerritoryRouterDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  regionCode: "NA-WEST",
  matchStrategy: "geo-account-owner",
  priority: "100",
};

function draftFromRecord(record: Batch9CrudRecord): TerritoryRouterDraft {
  const regionCode =
    typeof record.config.regionCode === "string" ? record.config.regionCode : EMPTY_DRAFT.regionCode;
  const matchStrategy =
    typeof record.config.matchStrategy === "string" ? record.config.matchStrategy : EMPTY_DRAFT.matchStrategy;
  const priority =
    typeof record.config.priority === "number" || typeof record.config.priority === "string"
      ? String(record.config.priority)
      : EMPTY_DRAFT.priority;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    regionCode,
    matchStrategy,
    priority,
  };
}

function buildTerritoryRouterConfig(draft: TerritoryRouterDraft): Record<string, unknown> {
  const parsedPriority = Number(draft.priority);
  const priority = Number.isFinite(parsedPriority) && parsedPriority >= 0 ? parsedPriority : 100;
  return {
    regionCode: draft.regionCode.trim() || "NA-WEST",
    matchStrategy: draft.matchStrategy.trim() || "geo-account-owner",
    priority,
  };
}

function useTerritoryRouterCrud(auth: Batch9AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch9CrudState, INITIAL_BATCH9_CRUD_STATE);
  const [draft, setDraft] = useState<TerritoryRouterDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch9CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f42");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load territory router rules.";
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
      const config = buildTerritoryRouterConfig(draft);
      try {
        const record = draft.id
          ? await client.update("f42", {
              id: draft.id,
              name: draft.name.trim(),
              status: draft.status,
              config,
              expectedVersion: draft.expectedVersion ?? undefined,
            })
          : await client.create("f42", { name: draft.name.trim(), status: draft.status, config });
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to save territory router rule.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch9CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f42", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to delete territory router rule.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface TerritoryRouterFormProps {
  draft: TerritoryRouterDraft;
  mutating: boolean;
  onChange: (next: TerritoryRouterDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function TerritoryRouterForm(props: TerritoryRouterFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  return (
    <form aria-label="Territory Router Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Territory Name
        <input
          aria-label="Territory Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="North America Enterprise West"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Region Code
        <select
          aria-label="Region Code"
          onChange={(event) => onChange({ ...draft, regionCode: event.target.value })}
          value={draft.regionCode}>
          <option value="NA-WEST">NA West</option>
          <option value="NA-EAST">NA East</option>
          <option value="EMEA">EMEA</option>
          <option value="APAC">APAC</option>
        </select>
      </label>
      <label>
        Match Strategy
        <select
          aria-label="Match Strategy"
          onChange={(event) => onChange({ ...draft, matchStrategy: event.target.value })}
          value={draft.matchStrategy}>
          <option value="geo-account-owner">Geo + Account Owner</option>
          <option value="domain-lookup">Domain Lookup</option>
          <option value="postal-prefix">Postal Prefix</option>
          <option value="segment-tier">Segment Tier</option>
        </select>
      </label>
      <label>
        Priority
        <input
          aria-label="Priority"
          onChange={(event) => onChange({ ...draft, priority: event.target.value })}
          placeholder="100"
          type="text"
          value={draft.priority}
        />
      </label>
      <label>
        Status
        <select
          aria-label="Territory Status"
          onChange={(event) => onChange({ ...draft, status: event.target.value })}
          value={draft.status}>
          <option value="active">Active</option>
          <option value="paused">Paused</option>
          <option value="draft">Draft</option>
        </select>
      </label>
      <div className="alcalen-form-actions">
        <button disabled={mutating} type="submit">
          {draft.id ? "Update Territory" : "Create Territory"}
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

interface TerritoryRouterListProps {
  items: Batch9CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch9CrudRecord) => void;
  onDelete: (record: Batch9CrudRecord) => void;
}

function TerritoryRouterList(props: TerritoryRouterListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading territory router rules...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No territory router rules configured yet.</p>;
  }
  return (
    <ul aria-label="Territory Router Rules" className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong>{" "}
            <span>
              ({record.status}, v{record.version})
            </span>
            <p>
              Region: {String(record.config.regionCode ?? "NA-WEST")} | Strategy:{" "}
              {String(record.config.matchStrategy ?? "geo-account-owner")} | Priority:{" "}
              {String(record.config.priority ?? 100)}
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

function TerritoryRouterCrudPanel(props: TerritoryRouterCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useTerritoryRouterCrud(
    props.auth
  );

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F42 Territory Router"
      className="alcalen-crud-panel"
      data-endpoint={TERRITORY_ROUTER_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F42: Territory Router"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Territory routing index healthy
        </p>
      )}
      <TerritoryRouterForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <TerritoryRouterList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { TERRITORY_ROUTER_ENDPOINT, TerritoryRouterCrudPanel };
export type { TerritoryRouterCrudPanelProps };
