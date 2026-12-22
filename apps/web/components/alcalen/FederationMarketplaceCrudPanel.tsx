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

const FEDERATION_MARKETPLACE_ENDPOINT = BATCH8_ENDPOINTS.f37;

interface FederationMarketplaceCrudPanelProps {
  auth: Batch8AuthConfig;
}

interface FederationMarketplaceDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  publisherOrg: string;
  trustTier: string;
  revenueShareBps: string;
}

const EMPTY_DRAFT: FederationMarketplaceDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  publisherOrg: "alcalen-official",
  trustTier: "verified",
  revenueShareBps: "1500",
};

function draftFromRecord(record: Batch8CrudRecord): FederationMarketplaceDraft {
  const publisherOrg =
    typeof record.config.publisherOrg === "string" ? record.config.publisherOrg : EMPTY_DRAFT.publisherOrg;
  const trustTier =
    typeof record.config.trustTier === "string" ? record.config.trustTier : EMPTY_DRAFT.trustTier;
  const revenueShareBps =
    typeof record.config.revenueShareBps === "number" || typeof record.config.revenueShareBps === "string"
      ? String(record.config.revenueShareBps)
      : EMPTY_DRAFT.revenueShareBps;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    publisherOrg,
    trustTier,
    revenueShareBps,
  };
}

function buildFederationMarketplaceConfig(draft: FederationMarketplaceDraft): Record<string, unknown> {
  const parsedBps = Number(draft.revenueShareBps);
  const revenueShareBps = Number.isFinite(parsedBps) && parsedBps >= 0 ? parsedBps : 1500;
  return {
    publisherOrg: draft.publisherOrg.trim() || "alcalen-official",
    trustTier: draft.trustTier.trim() || "verified",
    revenueShareBps,
  };
}

function useFederationMarketplaceCrud(auth: Batch8AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch8CrudState, INITIAL_BATCH8_CRUD_STATE);
  const [draft, setDraft] = useState<FederationMarketplaceDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch8CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f37");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load marketplace listings.";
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
      const config = buildFederationMarketplaceConfig(draft);
      try {
        const record = draft.id
          ? await client.update("f37", {
              id: draft.id,
              name: draft.name.trim(),
              status: draft.status,
              config,
              expectedVersion: draft.expectedVersion ?? undefined,
            })
          : await client.create("f37", { name: draft.name.trim(), status: draft.status, config });
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to save marketplace listing.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch8CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f37", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to delete marketplace listing.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface FederationMarketplaceFormProps {
  draft: FederationMarketplaceDraft;
  mutating: boolean;
  onChange: (next: FederationMarketplaceDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function FederationMarketplaceForm(props: FederationMarketplaceFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  return (
    <form aria-label="Federation Marketplace Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Listing Name
        <input
          aria-label="Listing Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Enterprise Connector Pack"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Publisher Organization
        <input
          aria-label="Publisher Organization"
          onChange={(event) => onChange({ ...draft, publisherOrg: event.target.value })}
          placeholder="alcalen-official"
          type="text"
          value={draft.publisherOrg}
        />
      </label>
      <label>
        Trust Tier
        <select
          aria-label="Trust Tier"
          onChange={(event) => onChange({ ...draft, trustTier: event.target.value })}
          value={draft.trustTier}>
          <option value="verified">Verified</option>
          <option value="partner">Partner</option>
          <option value="community">Community</option>
          <option value="internal">Internal</option>
        </select>
      </label>
      <label>
        Revenue Share (bps)
        <input
          aria-label="Revenue Share (bps)"
          onChange={(event) => onChange({ ...draft, revenueShareBps: event.target.value })}
          placeholder="1500"
          type="text"
          value={draft.revenueShareBps}
        />
      </label>
      <label>
        Status
        <select
          aria-label="Listing Status"
          onChange={(event) => onChange({ ...draft, status: event.target.value })}
          value={draft.status}>
          <option value="active">Active</option>
          <option value="paused">Paused</option>
          <option value="draft">Draft</option>
        </select>
      </label>
      <div className="alcalen-form-actions">
        <button disabled={mutating} type="submit">
          {draft.id ? "Update Listing" : "Create Listing"}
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

interface FederationMarketplaceListProps {
  items: Batch8CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch8CrudRecord) => void;
  onDelete: (record: Batch8CrudRecord) => void;
}

function FederationMarketplaceList(props: FederationMarketplaceListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading marketplace listings...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No marketplace listings configured yet.</p>;
  }
  return (
    <ul aria-label="Federation Marketplace Listings" className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong>{" "}
            <span>
              ({record.status}, v{record.version})
            </span>
            <p>
              Publisher: {String(record.config.publisherOrg ?? "alcalen-official")} | Trust:{" "}
              {String(record.config.trustTier ?? "verified")} | Share:{" "}
              {String(record.config.revenueShareBps ?? 1500)} bps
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

function FederationMarketplaceCrudPanel(props: FederationMarketplaceCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useFederationMarketplaceCrud(
    props.auth
  );

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F37 Federation Marketplace"
      className="alcalen-crud-panel"
      data-endpoint={FEDERATION_MARKETPLACE_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F37: Federation Marketplace"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Federation marketplace healthy
        </p>
      )}
      <FederationMarketplaceForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <FederationMarketplaceList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { FEDERATION_MARKETPLACE_ENDPOINT, FederationMarketplaceCrudPanel };
export type { FederationMarketplaceCrudPanelProps };
