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

const ATOMS_SDK_V2_ENDPOINT = BATCH9_ENDPOINTS.f45;

interface AtomsSdkV2CrudPanelProps {
  auth: Batch9AuthConfig;
}

interface AtomsSdkV2Draft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  componentKind: string;
  themePreset: string;
  allowedOrigin: string;
}

const EMPTY_DRAFT: AtomsSdkV2Draft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  componentKind: "booker-embed",
  themePreset: "neutral-light",
  allowedOrigin: "https://app.example.com",
};

function draftFromRecord(record: Batch9CrudRecord): AtomsSdkV2Draft {
  const componentKind =
    typeof record.config.componentKind === "string" ? record.config.componentKind : EMPTY_DRAFT.componentKind;
  const themePreset =
    typeof record.config.themePreset === "string" ? record.config.themePreset : EMPTY_DRAFT.themePreset;
  const allowedOrigin =
    typeof record.config.allowedOrigin === "string" ? record.config.allowedOrigin : EMPTY_DRAFT.allowedOrigin;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    componentKind,
    themePreset,
    allowedOrigin,
  };
}

function buildAtomsSdkV2Config(draft: AtomsSdkV2Draft): Record<string, unknown> {
  return {
    componentKind: draft.componentKind.trim() || "booker-embed",
    themePreset: draft.themePreset.trim() || "neutral-light",
    allowedOrigin: draft.allowedOrigin.trim() || "https://app.example.com",
  };
}

function useAtomsSdkV2Crud(auth: Batch9AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch9CrudState, INITIAL_BATCH9_CRUD_STATE);
  const [draft, setDraft] = useState<AtomsSdkV2Draft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch9CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f45");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load Atoms SDK v2 presets.";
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
      const config = buildAtomsSdkV2Config(draft);
      try {
        const record = draft.id
          ? await client.update("f45", {
              id: draft.id,
              name: draft.name.trim(),
              status: draft.status,
              config,
              expectedVersion: draft.expectedVersion ?? undefined,
            })
          : await client.create("f45", { name: draft.name.trim(), status: draft.status, config });
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to save Atoms SDK v2 preset.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch9CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f45", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to delete Atoms SDK v2 preset.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface AtomsSdkV2FormProps {
  draft: AtomsSdkV2Draft;
  mutating: boolean;
  onChange: (next: AtomsSdkV2Draft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function AtomsSdkV2Form(props: AtomsSdkV2FormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  return (
    <form aria-label="Atoms SDK v2 Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Preset Name
        <input
          aria-label="Preset Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Partner Portal Booker Atom"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Component Kind
        <select
          aria-label="Component Kind"
          onChange={(event) => onChange({ ...draft, componentKind: event.target.value })}
          value={draft.componentKind}>
          <option value="booker-embed">Booker Embed</option>
          <option value="availability-settings">Availability Settings</option>
          <option value="calendar-connections">Calendar Connections</option>
          <option value="event-type-editor">Event Type Editor</option>
        </select>
      </label>
      <label>
        Theme Preset
        <select
          aria-label="Theme Preset"
          onChange={(event) => onChange({ ...draft, themePreset: event.target.value })}
          value={draft.themePreset}>
          <option value="neutral-light">Neutral Light</option>
          <option value="neutral-dark">Neutral Dark</option>
          <option value="brand-adaptive">Brand Adaptive</option>
        </select>
      </label>
      <label>
        Allowed Origin
        <input
          aria-label="Allowed Origin"
          onChange={(event) => onChange({ ...draft, allowedOrigin: event.target.value })}
          placeholder="https://app.example.com"
          type="text"
          value={draft.allowedOrigin}
        />
      </label>
      <label>
        Status
        <select
          aria-label="Preset Status"
          onChange={(event) => onChange({ ...draft, status: event.target.value })}
          value={draft.status}>
          <option value="active">Active</option>
          <option value="paused">Paused</option>
          <option value="draft">Draft</option>
        </select>
      </label>
      <div className="alcalen-form-actions">
        <button disabled={mutating} type="submit">
          {draft.id ? "Update Preset" : "Create Preset"}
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

interface AtomsSdkV2ListProps {
  items: Batch9CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch9CrudRecord) => void;
  onDelete: (record: Batch9CrudRecord) => void;
}

function AtomsSdkV2List(props: AtomsSdkV2ListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading Atoms SDK v2 presets...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No Atoms SDK v2 presets configured yet.</p>;
  }
  return (
    <ul aria-label="Atoms SDK v2 Presets" className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong>{" "}
            <span>
              ({record.status}, v{record.version})
            </span>
            <p>
              Kind: {String(record.config.componentKind ?? "booker-embed")} | Theme:{" "}
              {String(record.config.themePreset ?? "neutral-light")} | Origin:{" "}
              {String(record.config.allowedOrigin ?? "https://app.example.com")}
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

function AtomsSdkV2CrudPanel(props: AtomsSdkV2CrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useAtomsSdkV2Crud(props.auth);

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F45 Atoms SDK v2"
      className="alcalen-crud-panel"
      data-endpoint={ATOMS_SDK_V2_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F45: Atoms SDK v2"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Atoms SDK v2 registry healthy
        </p>
      )}
      <AtomsSdkV2Form
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <AtomsSdkV2List
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { ATOMS_SDK_V2_ENDPOINT, AtomsSdkV2CrudPanel };
export type { AtomsSdkV2CrudPanelProps };
