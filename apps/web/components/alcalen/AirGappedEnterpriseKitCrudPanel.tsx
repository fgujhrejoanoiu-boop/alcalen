"use client";

import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import type { Batch15AuthConfig, Batch15CrudRecord } from "./AlcalenBatch15CrudClient";
import {
  BATCH15_ENDPOINTS,
  createBatch15CrudClient,
  INITIAL_BATCH15_CRUD_STATE,
  reduceBatch15CrudState,
} from "./AlcalenBatch15CrudClient";
import { AlcalenPanelChrome } from "./AlcalenPanelChrome";

const AIR_GAPPED_ENTERPRISE_KIT_ENDPOINT = BATCH15_ENDPOINTS.f75;

interface AirGappedEnterpriseKitCrudPanelProps {
  auth: Batch15AuthConfig;
}

interface AirGappedEnterpriseKitDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  bundleChannel: string;
  licenseValidityDays: number;
  enforceSignatureVerification: boolean;
}

const EMPTY_DRAFT: AirGappedEnterpriseKitDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  bundleChannel: "lts_signed",
  licenseValidityDays: 365,
  enforceSignatureVerification: true,
};

function draftFromRecord(record: Batch15CrudRecord): AirGappedEnterpriseKitDraft {
  const bundleChannel =
    typeof record.config.bundleChannel === "string" ? record.config.bundleChannel : EMPTY_DRAFT.bundleChannel;
  const licenseValidityDays =
    typeof record.config.licenseValidityDays === "number" &&
    Number.isFinite(record.config.licenseValidityDays)
      ? record.config.licenseValidityDays
      : EMPTY_DRAFT.licenseValidityDays;
  const enforceSignatureVerification =
    typeof record.config.enforceSignatureVerification === "boolean"
      ? record.config.enforceSignatureVerification
      : EMPTY_DRAFT.enforceSignatureVerification;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    bundleChannel,
    licenseValidityDays,
    enforceSignatureVerification,
  };
}

function buildAirGappedEnterpriseKitConfig(draft: AirGappedEnterpriseKitDraft): Record<string, unknown> {
  return {
    bundleChannel: draft.bundleChannel.trim() || "lts_signed",
    licenseValidityDays: Math.max(1, Math.round(draft.licenseValidityDays)),
    enforceSignatureVerification: draft.enforceSignatureVerification,
  };
}

function useAirGappedEnterpriseKitCrud(auth: Batch15AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch15CrudState, INITIAL_BATCH15_CRUD_STATE);
  const [draft, setDraft] = useState<AirGappedEnterpriseKitDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch15CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f75");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to load air-gapped enterprise kit bundles.";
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
      const config = buildAirGappedEnterpriseKitConfig(draft);
      try {
        let record: Batch15CrudRecord;
        if (draft.id) {
          record = await client.update("f75", {
            id: draft.id,
            name: draft.name.trim(),
            status: draft.status,
            config,
            expectedVersion: draft.expectedVersion ?? undefined,
          });
        } else {
          record = await client.create("f75", {
            name: draft.name.trim(),
            status: draft.status,
            config,
          });
        }
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to save air-gapped enterprise kit bundle.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch15CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f75", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to delete air-gapped enterprise kit bundle.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface AirGappedEnterpriseKitFormProps {
  draft: AirGappedEnterpriseKitDraft;
  mutating: boolean;
  onChange: (next: AirGappedEnterpriseKitDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function AirGappedEnterpriseKitForm(props: AirGappedEnterpriseKitFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  const submitLabel = draft.id ? "Update Enterprise Kit" : "Create Enterprise Kit";
  return (
    <form aria-label="Air-Gapped Enterprise Kit Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Bundle Name
        <input
          aria-label="Enterprise Kit Bundle Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Sovereign Defense LTS Bundle"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Bundle Channel
        <select
          aria-label="Bundle Channel"
          onChange={(event) => onChange({ ...draft, bundleChannel: event.target.value })}
          value={draft.bundleChannel}>
          <option value="lts_signed">LTS Signed</option>
          <option value="stable_verified">Stable Verified</option>
          <option value="custom_mirror">Custom Mirror</option>
        </select>
      </label>
      <label>
        License Validity Days
        <input
          aria-label="License Validity Days"
          min={1}
          onChange={(event) => onChange({ ...draft, licenseValidityDays: Number(event.target.value) || 1 })}
          type="number"
          value={draft.licenseValidityDays}
        />
      </label>
      <label>
        <input
          aria-label="Enforce Signature Verification"
          checked={draft.enforceSignatureVerification}
          onChange={(event) => onChange({ ...draft, enforceSignatureVerification: event.target.checked })}
          type="checkbox"
        />
        Enforce Signature Verification
      </label>
      <label>
        Status
        <select
          aria-label="Enterprise Kit Status"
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

interface AirGappedEnterpriseKitListProps {
  items: Batch15CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch15CrudRecord) => void;
  onDelete: (record: Batch15CrudRecord) => void;
}

function AirGappedEnterpriseKitList(props: AirGappedEnterpriseKitListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading air-gapped enterprise kit bundles...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No air-gapped enterprise kit bundles configured yet.</p>;
  }
  return (
    <ul aria-label="Air-Gapped Enterprise Kit Bundles" className="alcalen-record-list">
      {props.items.map((record) => {
        const sigLabel = record.config.enforceSignatureVerification === false ? "Optional" : "Enforced";
        return (
          <li className="alcalen-record-row" key={record.id}>
            <div>
              <strong>{record.name}</strong>{" "}
              <span>
                ({record.status}, v{record.version})
              </span>
              <p>
                Channel: {String(record.config.bundleChannel ?? "lts_signed")} | Validity:{" "}
                {String(record.config.licenseValidityDays ?? 365)}d | Signature: {sigLabel}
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

function AirGappedEnterpriseKitCrudPanel(props: AirGappedEnterpriseKitCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useAirGappedEnterpriseKitCrud(
    props.auth
  );

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R19-F75 Air-Gapped Enterprise Kit"
      className="alcalen-crud-panel"
      data-endpoint={AIR_GAPPED_ENTERPRISE_KIT_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R19-F75: Air-Gapped Enterprise Kit"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Air-gapped enterprise kit healthy
        </p>
      )}
      <AirGappedEnterpriseKitForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <AirGappedEnterpriseKitList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { AIR_GAPPED_ENTERPRISE_KIT_ENDPOINT, AirGappedEnterpriseKitCrudPanel };
export type { AirGappedEnterpriseKitCrudPanelProps };
