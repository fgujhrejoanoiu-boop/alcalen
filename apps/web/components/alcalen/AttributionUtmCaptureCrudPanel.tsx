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

const ATTRIBUTION_UTM_CAPTURE_ENDPOINT = BATCH11_ENDPOINTS.f52;

interface AttributionUtmCaptureCrudPanelProps {
  auth: Batch11AuthConfig;
}

interface AttributionUtmCaptureDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  captureKeys: string;
  attributionModel: string;
  cookieTtlDays: string;
}

const EMPTY_DRAFT: AttributionUtmCaptureDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  captureKeys: "utm_source,utm_medium,utm_campaign,gclid",
  attributionModel: "first-touch",
  cookieTtlDays: "30",
};

function draftFromRecord(record: Batch11CrudRecord): AttributionUtmCaptureDraft {
  const captureKeys =
    typeof record.config.captureKeys === "string" ? record.config.captureKeys : EMPTY_DRAFT.captureKeys;
  const attributionModel =
    typeof record.config.attributionModel === "string"
      ? record.config.attributionModel
      : EMPTY_DRAFT.attributionModel;
  let cookieTtlDays = EMPTY_DRAFT.cookieTtlDays;
  if (typeof record.config.cookieTtlDays === "number" || typeof record.config.cookieTtlDays === "string") {
    cookieTtlDays = String(record.config.cookieTtlDays);
  }
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    captureKeys,
    attributionModel,
    cookieTtlDays,
  };
}

function buildAttributionUtmCaptureConfig(draft: AttributionUtmCaptureDraft): Record<string, unknown> {
  const parsedTtl = Number(draft.cookieTtlDays);
  const cookieTtlDays = Number.isFinite(parsedTtl) && parsedTtl > 0 ? parsedTtl : 30;
  return {
    captureKeys: draft.captureKeys.trim() || "utm_source,utm_medium,utm_campaign,gclid",
    attributionModel: draft.attributionModel.trim() || "first-touch",
    cookieTtlDays,
  };
}

function useAttributionUtmCaptureCrud(auth: Batch11AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch11CrudState, INITIAL_BATCH11_CRUD_STATE);
  const [draft, setDraft] = useState<AttributionUtmCaptureDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch11CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f52");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to load attribution UTM capture rules.";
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
      const config = buildAttributionUtmCaptureConfig(draft);
      try {
        let record: Batch11CrudRecord;
        if (draft.id) {
          record = await client.update("f52", {
            id: draft.id,
            name: draft.name.trim(),
            status: draft.status,
            config,
            expectedVersion: draft.expectedVersion ?? undefined,
          });
        } else {
          record = await client.create("f52", {
            name: draft.name.trim(),
            status: draft.status,
            config,
          });
        }
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to save attribution UTM capture rule.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch11CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f52", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to delete attribution UTM capture rule.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface AttributionUtmCaptureFormProps {
  draft: AttributionUtmCaptureDraft;
  mutating: boolean;
  onChange: (next: AttributionUtmCaptureDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function AttributionUtmCaptureForm(props: AttributionUtmCaptureFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  const submitLabel = draft.id ? "Update Capture Rule" : "Create Capture Rule";
  return (
    <form aria-label="Attribution UTM Capture Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Capture Rule Name
        <input
          aria-label="Capture Rule Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Paid Search Hidden UTM Rule"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Captured Query Keys
        <input
          aria-label="Captured Query Keys"
          onChange={(event) => onChange({ ...draft, captureKeys: event.target.value })}
          placeholder="utm_source,utm_medium,utm_campaign,gclid"
          type="text"
          value={draft.captureKeys}
        />
      </label>
      <label>
        Attribution Model
        <select
          aria-label="Attribution Model"
          onChange={(event) => onChange({ ...draft, attributionModel: event.target.value })}
          value={draft.attributionModel}>
          <option value="first-touch">First Touch</option>
          <option value="last-touch">Last Touch</option>
          <option value="multi-touch">Multi Touch</option>
        </select>
      </label>
      <label>
        Cookie TTL (Days)
        <input
          aria-label="Cookie TTL Days"
          onChange={(event) => onChange({ ...draft, cookieTtlDays: event.target.value })}
          placeholder="30"
          type="text"
          value={draft.cookieTtlDays}
        />
      </label>
      <label>
        Status
        <select
          aria-label="Capture Rule Status"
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

interface AttributionUtmCaptureListProps {
  items: Batch11CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch11CrudRecord) => void;
  onDelete: (record: Batch11CrudRecord) => void;
}

function AttributionUtmCaptureList(props: AttributionUtmCaptureListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading attribution UTM capture rules...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No attribution UTM capture rules configured yet.</p>;
  }
  return (
    <ul aria-label="Attribution UTM Capture Rules" className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong>{" "}
            <span>
              ({record.status}, v{record.version})
            </span>
            <p>
              Keys: {String(record.config.captureKeys ?? "utm_source,utm_medium,utm_campaign,gclid")} | Model:{" "}
              {String(record.config.attributionModel ?? "first-touch")} | TTL:{" "}
              {String(record.config.cookieTtlDays ?? 30)}d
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

function AttributionUtmCaptureCrudPanel(props: AttributionUtmCaptureCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useAttributionUtmCaptureCrud(
    props.auth
  );

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F52 R29 Attribution & Hidden UTM Capture"
      className="alcalen-crud-panel"
      data-endpoint={ATTRIBUTION_UTM_CAPTURE_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F52: R29 Attribution & Hidden UTM Capture"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Attribution UTM capture healthy
        </p>
      )}
      <AttributionUtmCaptureForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <AttributionUtmCaptureList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { ATTRIBUTION_UTM_CAPTURE_ENDPOINT, AttributionUtmCaptureCrudPanel };
export type { AttributionUtmCaptureCrudPanelProps };
