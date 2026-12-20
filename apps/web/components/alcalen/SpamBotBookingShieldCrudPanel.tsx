"use client";

import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import type { Batch13AuthConfig, Batch13CrudRecord } from "./AlcalenBatch13CrudClient";
import {
  BATCH13_ENDPOINTS,
  createBatch13CrudClient,
  INITIAL_BATCH13_CRUD_STATE,
  reduceBatch13CrudState,
} from "./AlcalenBatch13CrudClient";
import { AlcalenPanelChrome } from "./AlcalenPanelChrome";

const SPAM_BOT_BOOKING_SHIELD_ENDPOINT = BATCH13_ENDPOINTS.f63;

interface SpamBotBookingShieldCrudPanelProps {
  auth: Batch13AuthConfig;
}

interface SpamBotBookingShieldDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  maxRiskScore: number;
  challengeMode: string;
  blockDisposableDomains: boolean;
}

const EMPTY_DRAFT: SpamBotBookingShieldDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  maxRiskScore: 70,
  challengeMode: "turnstile",
  blockDisposableDomains: true,
};

function draftFromRecord(record: Batch13CrudRecord): SpamBotBookingShieldDraft {
  const maxRiskScore =
    typeof record.config.maxRiskScore === "number" && Number.isFinite(record.config.maxRiskScore)
      ? record.config.maxRiskScore
      : EMPTY_DRAFT.maxRiskScore;
  const challengeMode =
    typeof record.config.challengeMode === "string" ? record.config.challengeMode : EMPTY_DRAFT.challengeMode;
  const blockDisposableDomains =
    typeof record.config.blockDisposableDomains === "boolean"
      ? record.config.blockDisposableDomains
      : EMPTY_DRAFT.blockDisposableDomains;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    maxRiskScore,
    challengeMode,
    blockDisposableDomains,
  };
}

function buildSpamBotBookingShieldConfig(draft: SpamBotBookingShieldDraft): Record<string, unknown> {
  const boundedScore = Math.max(
    0,
    Math.min(100, Number.isFinite(draft.maxRiskScore) ? draft.maxRiskScore : 70)
  );
  return {
    maxRiskScore: boundedScore,
    challengeMode: draft.challengeMode.trim() || "turnstile",
    blockDisposableDomains: draft.blockDisposableDomains,
  };
}

function useSpamBotBookingShieldCrud(auth: Batch13AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch13CrudState, INITIAL_BATCH13_CRUD_STATE);
  const [draft, setDraft] = useState<SpamBotBookingShieldDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch13CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f63");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load booking shield policies.";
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
      const config = buildSpamBotBookingShieldConfig(draft);
      try {
        let record: Batch13CrudRecord;
        if (draft.id) {
          record = await client.update("f63", {
            id: draft.id,
            name: draft.name.trim(),
            status: draft.status,
            config,
            expectedVersion: draft.expectedVersion ?? undefined,
          });
        } else {
          record = await client.create("f63", {
            name: draft.name.trim(),
            status: draft.status,
            config,
          });
        }
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to save booking shield policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch13CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f63", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to delete booking shield policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface SpamBotBookingShieldFormProps {
  draft: SpamBotBookingShieldDraft;
  mutating: boolean;
  onChange: (next: SpamBotBookingShieldDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function SpamBotBookingShieldForm(props: SpamBotBookingShieldFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  const submitLabel = draft.id ? "Update Shield Policy" : "Create Shield Policy";
  return (
    <form aria-label="Spam & Bot Booking Shield Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Shield Policy Name
        <input
          aria-label="Shield Policy Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Public Demo Page Bot Shield"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Max Risk Score
        <input
          aria-label="Max Risk Score"
          max={100}
          min={0}
          onChange={(event) => onChange({ ...draft, maxRiskScore: Number(event.target.value) })}
          type="number"
          value={draft.maxRiskScore}
        />
      </label>
      <label>
        Challenge Mode
        <select
          aria-label="Challenge Mode"
          onChange={(event) => onChange({ ...draft, challengeMode: event.target.value })}
          value={draft.challengeMode}>
          <option value="turnstile">Turnstile</option>
          <option value="invisible_pow">Invisible PoW</option>
          <option value="block_immediately">Block Immediately</option>
        </select>
      </label>
      <label>
        <input
          aria-label="Block Disposable Domains"
          checked={draft.blockDisposableDomains}
          onChange={(event) => onChange({ ...draft, blockDisposableDomains: event.target.checked })}
          type="checkbox"
        />
        Block Disposable Domains
      </label>
      <label>
        Status
        <select
          aria-label="Shield Policy Status"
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

interface SpamBotBookingShieldListProps {
  items: Batch13CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch13CrudRecord) => void;
  onDelete: (record: Batch13CrudRecord) => void;
}

function SpamBotBookingShieldList(props: SpamBotBookingShieldListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading booking shield policies...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No booking shield policies configured yet.</p>;
  }
  return (
    <ul aria-label="Spam & Bot Booking Shield Policies" className="alcalen-record-list">
      {props.items.map((record) => {
        const disposableLabel = record.config.blockDisposableDomains === false ? "Allowed" : "Blocked";
        return (
          <li className="alcalen-record-row" key={record.id}>
            <div>
              <strong>{record.name}</strong>{" "}
              <span>
                ({record.status}, v{record.version})
              </span>
              <p>
                Max Risk: {String(record.config.maxRiskScore ?? 70)} | Challenge:{" "}
                {String(record.config.challengeMode ?? "turnstile")} | Disposable: {disposableLabel}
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

function SpamBotBookingShieldCrudPanel(props: SpamBotBookingShieldCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useSpamBotBookingShieldCrud(
    props.auth
  );

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F63 Spam & Bot Booking Shield"
      className="alcalen-crud-panel"
      data-endpoint={SPAM_BOT_BOOKING_SHIELD_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F63: Spam & Bot Booking Shield"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Booking shield healthy
        </p>
      )}
      <SpamBotBookingShieldForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <SpamBotBookingShieldList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { SPAM_BOT_BOOKING_SHIELD_ENDPOINT, SpamBotBookingShieldCrudPanel };
export type { SpamBotBookingShieldCrudPanelProps };
