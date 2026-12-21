"use client";

import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import type { Batch7AuthConfig, Batch7CrudRecord } from "./AlcalenBatch7CrudClient";
import {
  BATCH7_ENDPOINTS,
  createBatch7CrudClient,
  INITIAL_BATCH7_CRUD_STATE,
  reduceBatch7CrudState,
} from "./AlcalenBatch7CrudClient";
import { AlcalenPanelChrome } from "./AlcalenPanelChrome";

const I18N_COMPLIANCE_ENDPOINT = BATCH7_ENDPOINTS.f33;

interface I18nComplianceCrudPanelProps {
  auth: Batch7AuthConfig;
}

interface I18nComplianceDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  defaultLocale: string;
  compliancePack: string;
  retentionDays: string;
}

const EMPTY_DRAFT: I18nComplianceDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  defaultLocale: "en-US",
  compliancePack: "gdpr-dpdp",
  retentionDays: "365",
};

function draftFromRecord(record: Batch7CrudRecord): I18nComplianceDraft {
  const defaultLocale =
    typeof record.config.defaultLocale === "string" ? record.config.defaultLocale : EMPTY_DRAFT.defaultLocale;
  const compliancePack =
    typeof record.config.compliancePack === "string"
      ? record.config.compliancePack
      : EMPTY_DRAFT.compliancePack;
  const retentionDays =
    typeof record.config.retentionDays === "number"
      ? String(record.config.retentionDays)
      : EMPTY_DRAFT.retentionDays;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    defaultLocale,
    compliancePack,
    retentionDays,
  };
}

function buildI18nComplianceConfig(draft: I18nComplianceDraft): Record<string, unknown> {
  const retention = Number.parseInt(draft.retentionDays, 10);
  return {
    defaultLocale: draft.defaultLocale.trim() || "en-US",
    compliancePack: draft.compliancePack.trim() || "gdpr-dpdp",
    retentionDays: Number.isFinite(retention) && retention > 0 ? retention : 365,
  };
}

function useI18nComplianceCrud(auth: Batch7AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch7CrudState, INITIAL_BATCH7_CRUD_STATE);
  const [draft, setDraft] = useState<I18nComplianceDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch7CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f33");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load i18n compliance policies.";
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
      const config = buildI18nComplianceConfig(draft);
      try {
        const record = draft.id
          ? await client.update("f33", {
              id: draft.id,
              name: draft.name.trim(),
              status: draft.status,
              config,
              expectedVersion: draft.expectedVersion ?? undefined,
            })
          : await client.create("f33", { name: draft.name.trim(), status: draft.status, config });
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to save i18n compliance policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch7CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f33", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to delete i18n compliance policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface I18nComplianceFormProps {
  draft: I18nComplianceDraft;
  mutating: boolean;
  onChange: (next: I18nComplianceDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function I18nComplianceForm(props: I18nComplianceFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  return (
    <form aria-label="i18n Compliance Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Policy Name
        <input
          aria-label="Policy Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="EMEA Privacy & Localization Pack"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Default Locale
        <input
          aria-label="Default Locale"
          onChange={(event) => onChange({ ...draft, defaultLocale: event.target.value })}
          placeholder="en-US"
          type="text"
          value={draft.defaultLocale}
        />
      </label>
      <label>
        Compliance Pack
        <select
          aria-label="Compliance Pack"
          onChange={(event) => onChange({ ...draft, compliancePack: event.target.value })}
          value={draft.compliancePack}>
          <option value="gdpr-dpdp">GDPR + DPDP</option>
          <option value="soc2-iso27001">SOC 2 + ISO 27001</option>
          <option value="hipaa-baa">HIPAA BAA</option>
        </select>
      </label>
      <label>
        Retention (days)
        <input
          aria-label="Retention Days"
          min="1"
          onChange={(event) => onChange({ ...draft, retentionDays: event.target.value })}
          type="number"
          value={draft.retentionDays}
        />
      </label>
      <label>
        Status
        <select
          aria-label="Policy Status"
          onChange={(event) => onChange({ ...draft, status: event.target.value })}
          value={draft.status}>
          <option value="active">Active</option>
          <option value="paused">Paused</option>
          <option value="draft">Draft</option>
        </select>
      </label>
      <div className="alcalen-form-actions">
        <button disabled={mutating} type="submit">
          {draft.id ? "Update Compliance Policy" : "Create Compliance Policy"}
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

interface I18nComplianceListProps {
  items: Batch7CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch7CrudRecord) => void;
  onDelete: (record: Batch7CrudRecord) => void;
}

function I18nComplianceList(props: I18nComplianceListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading i18n compliance policies...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No i18n compliance policies configured yet.</p>;
  }
  return (
    <ul aria-label="i18n Compliance Policies" className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong>{" "}
            <span>
              ({record.status}, v{record.version})
            </span>
            <p>
              Locale: {String(record.config.defaultLocale ?? "en-US")} | Pack:{" "}
              {String(record.config.compliancePack ?? "gdpr-dpdp")} | Retention:{" "}
              {String(record.config.retentionDays ?? 365)}d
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

function I18nComplianceCrudPanel(props: I18nComplianceCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useI18nComplianceCrud(
    props.auth
  );

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F33 Internationalization and Compliance Packs"
      className="alcalen-crud-panel"
      data-endpoint={I18N_COMPLIANCE_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F33: i18n & Compliance Packs"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          i18n compliance control plane healthy
        </p>
      )}
      <I18nComplianceForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <I18nComplianceList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { I18N_COMPLIANCE_ENDPOINT, I18nComplianceCrudPanel };
export type { I18nComplianceCrudPanelProps };
