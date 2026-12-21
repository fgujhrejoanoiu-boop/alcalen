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

const HIPAA_ZERO_PII_MASKING_ENDPOINT = BATCH11_ENDPOINTS.f55;

interface HipaaZeroPiiMaskingCrudPanelProps {
  auth: Batch11AuthConfig;
}

interface HipaaZeroPiiMaskingDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  maskingProfile: string;
  placeholderTitle: string;
  retentionDays: string;
}

const EMPTY_DRAFT: HipaaZeroPiiMaskingDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  maskingProfile: "strict-zero-pii",
  placeholderTitle: "Busy",
  retentionDays: "90",
};

function draftFromRecord(record: Batch11CrudRecord): HipaaZeroPiiMaskingDraft {
  const maskingProfile =
    typeof record.config.maskingProfile === "string"
      ? record.config.maskingProfile
      : EMPTY_DRAFT.maskingProfile;
  const placeholderTitle =
    typeof record.config.placeholderTitle === "string"
      ? record.config.placeholderTitle
      : EMPTY_DRAFT.placeholderTitle;
  let retentionDays = EMPTY_DRAFT.retentionDays;
  if (typeof record.config.retentionDays === "number" || typeof record.config.retentionDays === "string") {
    retentionDays = String(record.config.retentionDays);
  }
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    maskingProfile,
    placeholderTitle,
    retentionDays,
  };
}

function buildHipaaZeroPiiMaskingConfig(draft: HipaaZeroPiiMaskingDraft): Record<string, unknown> {
  const parsedRetention = Number(draft.retentionDays);
  const retentionDays = Number.isFinite(parsedRetention) && parsedRetention > 0 ? parsedRetention : 90;
  return {
    maskingProfile: draft.maskingProfile.trim() || "strict-zero-pii",
    placeholderTitle: draft.placeholderTitle.trim() || "Busy",
    retentionDays,
  };
}

function useHipaaZeroPiiMaskingCrud(auth: Batch11AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch11CrudState, INITIAL_BATCH11_CRUD_STATE);
  const [draft, setDraft] = useState<HipaaZeroPiiMaskingDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch11CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f55");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to load HIPAA zero-PII masking policies.";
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
      const config = buildHipaaZeroPiiMaskingConfig(draft);
      try {
        let record: Batch11CrudRecord;
        if (draft.id) {
          record = await client.update("f55", {
            id: draft.id,
            name: draft.name.trim(),
            status: draft.status,
            config,
            expectedVersion: draft.expectedVersion ?? undefined,
          });
        } else {
          record = await client.create("f55", {
            name: draft.name.trim(),
            status: draft.status,
            config,
          });
        }
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to save HIPAA zero-PII masking policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch11CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f55", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to delete HIPAA zero-PII masking policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface HipaaZeroPiiMaskingFormProps {
  draft: HipaaZeroPiiMaskingDraft;
  mutating: boolean;
  onChange: (next: HipaaZeroPiiMaskingDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function HipaaZeroPiiMaskingForm(props: HipaaZeroPiiMaskingFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  const submitLabel = draft.id ? "Update Masking Policy" : "Create Masking Policy";
  return (
    <form aria-label="HIPAA Zero-PII Masking Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Masking Policy Name
        <input
          aria-label="Masking Policy Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Clinical BAA Zero-PII Masking"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Masking Profile
        <select
          aria-label="Masking Profile"
          onChange={(event) => onChange({ ...draft, maskingProfile: event.target.value })}
          value={draft.maskingProfile}>
          <option value="strict-zero-pii">Strict Zero-PII</option>
          <option value="initials-only">Initials Only</option>
          <option value="audit-redacted">Audit Redacted</option>
        </select>
      </label>
      <label>
        Placeholder Event Title
        <input
          aria-label="Placeholder Event Title"
          onChange={(event) => onChange({ ...draft, placeholderTitle: event.target.value })}
          placeholder="Busy"
          type="text"
          value={draft.placeholderTitle}
        />
      </label>
      <label>
        Audit Log Retention (Days)
        <input
          aria-label="Audit Log Retention Days"
          onChange={(event) => onChange({ ...draft, retentionDays: event.target.value })}
          placeholder="90"
          type="text"
          value={draft.retentionDays}
        />
      </label>
      <label>
        Status
        <select
          aria-label="Masking Policy Status"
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

interface HipaaZeroPiiMaskingListProps {
  items: Batch11CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch11CrudRecord) => void;
  onDelete: (record: Batch11CrudRecord) => void;
}

function HipaaZeroPiiMaskingList(props: HipaaZeroPiiMaskingListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading HIPAA zero-PII masking policies...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No HIPAA zero-PII masking policies configured yet.</p>;
  }
  return (
    <ul aria-label="HIPAA Zero-PII Masking Policies" className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong>{" "}
            <span>
              ({record.status}, v{record.version})
            </span>
            <p>
              Profile: {String(record.config.maskingProfile ?? "strict-zero-pii")} | Placeholder:{" "}
              {String(record.config.placeholderTitle ?? "Busy")} | Retention:{" "}
              {String(record.config.retentionDays ?? 90)}d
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

function HipaaZeroPiiMaskingCrudPanel(props: HipaaZeroPiiMaskingCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useHipaaZeroPiiMaskingCrud(
    props.auth
  );

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F55 HIPAA BAA & Zero-PII Calendar Masking"
      className="alcalen-crud-panel"
      data-endpoint={HIPAA_ZERO_PII_MASKING_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F55: HIPAA BAA & Zero-PII Calendar Masking"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          HIPAA zero-PII masking healthy
        </p>
      )}
      <HipaaZeroPiiMaskingForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <HipaaZeroPiiMaskingList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { HIPAA_ZERO_PII_MASKING_ENDPOINT, HipaaZeroPiiMaskingCrudPanel };
export type { HipaaZeroPiiMaskingCrudPanelProps };
