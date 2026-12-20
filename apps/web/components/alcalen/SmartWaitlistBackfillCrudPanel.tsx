"use client";

import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import type { Batch11AuthConfig, Batch11CrudRecord } from "./AlcalenBatch11CrudClient";
import {
  BATCH11_ENDPOINTS,
  createBatch11CrudClient,
  INITIAL_BATCH11_CRUD_STATE,
  reduceBatch11CrudState,
} from "./AlcalenBatch11CrudClient";
import { AlcalenPanelChrome } from "./AlcalenPanelChrome";

const SMART_WAITLIST_BACKFILL_ENDPOINT = BATCH11_ENDPOINTS.f54;

interface SmartWaitlistBackfillCrudPanelProps {
  auth: Batch11AuthConfig;
}

interface SmartWaitlistBackfillDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  offerExpiryMinutes: string;
  priorityRule: string;
  maxConcurrentOffers: string;
}

const EMPTY_DRAFT: SmartWaitlistBackfillDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  offerExpiryMinutes: "15",
  priorityRule: "fifo",
  maxConcurrentOffers: "3",
};

function draftFromRecord(record: Batch11CrudRecord): SmartWaitlistBackfillDraft {
  let offerExpiryMinutes = EMPTY_DRAFT.offerExpiryMinutes;
  if (
    typeof record.config.offerExpiryMinutes === "number" ||
    typeof record.config.offerExpiryMinutes === "string"
  ) {
    offerExpiryMinutes = String(record.config.offerExpiryMinutes);
  }
  const priorityRule =
    typeof record.config.priorityRule === "string" ? record.config.priorityRule : EMPTY_DRAFT.priorityRule;
  let maxConcurrentOffers = EMPTY_DRAFT.maxConcurrentOffers;
  if (
    typeof record.config.maxConcurrentOffers === "number" ||
    typeof record.config.maxConcurrentOffers === "string"
  ) {
    maxConcurrentOffers = String(record.config.maxConcurrentOffers);
  }
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    offerExpiryMinutes,
    priorityRule,
    maxConcurrentOffers,
  };
}

function buildSmartWaitlistBackfillConfig(draft: SmartWaitlistBackfillDraft): Record<string, unknown> {
  const parsedExpiry = Number(draft.offerExpiryMinutes);
  const offerExpiryMinutes = Number.isFinite(parsedExpiry) && parsedExpiry > 0 ? parsedExpiry : 15;
  const parsedOffers = Number(draft.maxConcurrentOffers);
  const maxConcurrentOffers = Number.isFinite(parsedOffers) && parsedOffers > 0 ? parsedOffers : 3;
  return {
    offerExpiryMinutes,
    priorityRule: draft.priorityRule.trim() || "fifo",
    maxConcurrentOffers,
  };
}

function useSmartWaitlistBackfillCrud(auth: Batch11AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch11CrudState, INITIAL_BATCH11_CRUD_STATE);
  const [draft, setDraft] = useState<SmartWaitlistBackfillDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch11CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f54");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to load smart waitlist backfill rules.";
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
      const config = buildSmartWaitlistBackfillConfig(draft);
      try {
        let record: Batch11CrudRecord;
        if (draft.id) {
          record = await client.update("f54", {
            id: draft.id,
            name: draft.name.trim(),
            status: draft.status,
            config,
            expectedVersion: draft.expectedVersion ?? undefined,
          });
        } else {
          record = await client.create("f54", {
            name: draft.name.trim(),
            status: draft.status,
            config,
          });
        }
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to save smart waitlist backfill rule.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch11CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f54", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to delete smart waitlist backfill rule.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface SmartWaitlistBackfillFormProps {
  draft: SmartWaitlistBackfillDraft;
  mutating: boolean;
  onChange: (next: SmartWaitlistBackfillDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function SmartWaitlistBackfillForm(props: SmartWaitlistBackfillFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  const submitLabel = draft.id ? "Update Backfill Rule" : "Create Backfill Rule";
  return (
    <form aria-label="Smart Waitlist Backfill Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Backfill Rule Name
        <input
          aria-label="Backfill Rule Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Same-Day Cancellation Backfill"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Offer Expiry (Minutes)
        <input
          aria-label="Offer Expiry Minutes"
          onChange={(event) => onChange({ ...draft, offerExpiryMinutes: event.target.value })}
          placeholder="15"
          type="text"
          value={draft.offerExpiryMinutes}
        />
      </label>
      <label>
        Priority Rule
        <select
          aria-label="Priority Rule"
          onChange={(event) => onChange({ ...draft, priorityRule: event.target.value })}
          value={draft.priorityRule}>
          <option value="fifo">First In, First Out (FIFO)</option>
          <option value="highest-tier">Highest Tier</option>
          <option value="closest-match">Closest Time Match</option>
        </select>
      </label>
      <label>
        Max Concurrent Offers
        <input
          aria-label="Max Concurrent Offers"
          onChange={(event) => onChange({ ...draft, maxConcurrentOffers: event.target.value })}
          placeholder="3"
          type="text"
          value={draft.maxConcurrentOffers}
        />
      </label>
      <label>
        Status
        <select
          aria-label="Backfill Rule Status"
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

interface SmartWaitlistBackfillListProps {
  items: Batch11CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch11CrudRecord) => void;
  onDelete: (record: Batch11CrudRecord) => void;
}

function SmartWaitlistBackfillList(props: SmartWaitlistBackfillListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading smart waitlist backfill rules...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No smart waitlist backfill rules configured yet.</p>;
  }
  return (
    <ul aria-label="Smart Waitlist Backfill Rules" className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong>{" "}
            <span>
              ({record.status}, v{record.version})
            </span>
            <p>
              Expiry: {String(record.config.offerExpiryMinutes ?? 15)}m | Priority:{" "}
              {String(record.config.priorityRule ?? "fifo")} | Max Offers:{" "}
              {String(record.config.maxConcurrentOffers ?? 3)}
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

function SmartWaitlistBackfillCrudPanel(props: SmartWaitlistBackfillCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useSmartWaitlistBackfillCrud(
    props.auth
  );

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F54 Smart Waitlist & Cancellation Backfill"
      className="alcalen-crud-panel"
      data-endpoint={SMART_WAITLIST_BACKFILL_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F54: Smart Waitlist & Cancellation Backfill"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Smart waitlist backfill healthy
        </p>
      )}
      <SmartWaitlistBackfillForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <SmartWaitlistBackfillList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { SMART_WAITLIST_BACKFILL_ENDPOINT, SmartWaitlistBackfillCrudPanel };
export type { SmartWaitlistBackfillCrudPanelProps };
