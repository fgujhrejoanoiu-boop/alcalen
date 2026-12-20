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

const SMS_WHATSAPP_REMINDER_ENDPOINT = BATCH13_ENDPOINTS.f65;

interface SmsWhatsappReminderCrudPanelProps {
  auth: Batch13AuthConfig;
}

interface SmsWhatsappReminderDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  channel: string;
  sendOffsetMinutes: number;
  requireOptInConsent: boolean;
}

const EMPTY_DRAFT: SmsWhatsappReminderDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  channel: "whatsapp_first",
  sendOffsetMinutes: 60,
  requireOptInConsent: true,
};

function draftFromRecord(record: Batch13CrudRecord): SmsWhatsappReminderDraft {
  const channel = typeof record.config.channel === "string" ? record.config.channel : EMPTY_DRAFT.channel;
  const sendOffsetMinutes =
    typeof record.config.sendOffsetMinutes === "number" && Number.isFinite(record.config.sendOffsetMinutes)
      ? record.config.sendOffsetMinutes
      : EMPTY_DRAFT.sendOffsetMinutes;
  const requireOptInConsent =
    typeof record.config.requireOptInConsent === "boolean"
      ? record.config.requireOptInConsent
      : EMPTY_DRAFT.requireOptInConsent;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    channel,
    sendOffsetMinutes,
    requireOptInConsent,
  };
}

function buildSmsWhatsappReminderConfig(draft: SmsWhatsappReminderDraft): Record<string, unknown> {
  const boundedOffset = Math.max(
    5,
    Math.min(10080, Number.isFinite(draft.sendOffsetMinutes) ? draft.sendOffsetMinutes : 60)
  );
  return {
    channel: draft.channel.trim() || "whatsapp_first",
    sendOffsetMinutes: boundedOffset,
    requireOptInConsent: draft.requireOptInConsent,
  };
}

function useSmsWhatsappReminderCrud(auth: Batch13AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch13CrudState, INITIAL_BATCH13_CRUD_STATE);
  const [draft, setDraft] = useState<SmsWhatsappReminderDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch13CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f65");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to load SMS/WhatsApp reminder policies.";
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
      const config = buildSmsWhatsappReminderConfig(draft);
      try {
        let record: Batch13CrudRecord;
        if (draft.id) {
          record = await client.update("f65", {
            id: draft.id,
            name: draft.name.trim(),
            status: draft.status,
            config,
            expectedVersion: draft.expectedVersion ?? undefined,
          });
        } else {
          record = await client.create("f65", {
            name: draft.name.trim(),
            status: draft.status,
            config,
          });
        }
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to save SMS/WhatsApp reminder policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch13CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f65", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to delete SMS/WhatsApp reminder policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface SmsWhatsappReminderFormProps {
  draft: SmsWhatsappReminderDraft;
  mutating: boolean;
  onChange: (next: SmsWhatsappReminderDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function SmsWhatsappReminderForm(props: SmsWhatsappReminderFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  const submitLabel = draft.id ? "Update Reminder Policy" : "Create Reminder Policy";
  return (
    <form aria-label="SMS & WhatsApp Reminder Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Reminder Policy Name
        <input
          aria-label="Reminder Policy Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="1-Hour Pre-Demo WhatsApp Alert"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Delivery Channel
        <select
          aria-label="Delivery Channel"
          onChange={(event) => onChange({ ...draft, channel: event.target.value })}
          value={draft.channel}>
          <option value="whatsapp_first">WhatsApp First</option>
          <option value="sms_only">SMS Only</option>
          <option value="dual_fallback">Dual Fallback</option>
        </select>
      </label>
      <label>
        Send Offset Minutes
        <input
          aria-label="Send Offset Minutes"
          max={10080}
          min={5}
          onChange={(event) => onChange({ ...draft, sendOffsetMinutes: Number(event.target.value) })}
          type="number"
          value={draft.sendOffsetMinutes}
        />
      </label>
      <label>
        <input
          aria-label="Require Opt-In Consent"
          checked={draft.requireOptInConsent}
          onChange={(event) => onChange({ ...draft, requireOptInConsent: event.target.checked })}
          type="checkbox"
        />
        Require Opt-In Consent
      </label>
      <label>
        Status
        <select
          aria-label="Reminder Policy Status"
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

interface SmsWhatsappReminderListProps {
  items: Batch13CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch13CrudRecord) => void;
  onDelete: (record: Batch13CrudRecord) => void;
}

function SmsWhatsappReminderList(props: SmsWhatsappReminderListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading SMS/WhatsApp reminder policies...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No SMS/WhatsApp reminder policies configured yet.</p>;
  }
  return (
    <ul aria-label="SMS & WhatsApp Reminder Policies" className="alcalen-record-list">
      {props.items.map((record) => {
        const consentLabel = record.config.requireOptInConsent === false ? "Optional" : "Required";
        return (
          <li className="alcalen-record-row" key={record.id}>
            <div>
              <strong>{record.name}</strong>{" "}
              <span>
                ({record.status}, v{record.version})
              </span>
              <p>
                Channel: {String(record.config.channel ?? "whatsapp_first")} | Offset:{" "}
                {String(record.config.sendOffsetMinutes ?? 60)}m | Consent: {consentLabel}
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

function SmsWhatsappReminderCrudPanel(props: SmsWhatsappReminderCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useSmsWhatsappReminderCrud(
    props.auth
  );

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F65 SMS & WhatsApp Reminders"
      className="alcalen-crud-panel"
      data-endpoint={SMS_WHATSAPP_REMINDER_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F65: SMS & WhatsApp Reminders"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          SMS/WhatsApp reminders healthy
        </p>
      )}
      <SmsWhatsappReminderForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <SmsWhatsappReminderList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { SMS_WHATSAPP_REMINDER_ENDPOINT, SmsWhatsappReminderCrudPanel };
export type { SmsWhatsappReminderCrudPanelProps };
