"use client";

import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import type { Batch6AuthConfig, Batch6CrudRecord } from "./AlcalenBatch6CrudClient";
import {
  BATCH6_ENDPOINTS,
  createBatch6CrudClient,
  INITIAL_BATCH6_CRUD_STATE,
  reduceBatch6CrudState,
} from "./AlcalenBatch6CrudClient";
import { AlcalenPanelChrome } from "./AlcalenPanelChrome";

const VOICE_TTS_ENDPOINT = BATCH6_ENDPOINTS.f29;

interface VoiceTtsCrudPanelProps {
  auth: Batch6AuthConfig;
}

interface VoiceTtsDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  voiceProfile: string;
  sampleRateHz: string;
  streamingMode: string;
}

const EMPTY_DRAFT: VoiceTtsDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  voiceProfile: "neutral-en",
  sampleRateHz: "24000",
  streamingMode: "low-latency",
};

function draftFromRecord(record: Batch6CrudRecord): VoiceTtsDraft {
  const voiceProfile =
    typeof record.config.voiceProfile === "string" ? record.config.voiceProfile : EMPTY_DRAFT.voiceProfile;
  const sampleRateHz =
    typeof record.config.sampleRateHz === "number"
      ? String(record.config.sampleRateHz)
      : EMPTY_DRAFT.sampleRateHz;
  const streamingMode =
    typeof record.config.streamingMode === "string" ? record.config.streamingMode : EMPTY_DRAFT.streamingMode;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    voiceProfile,
    sampleRateHz,
    streamingMode,
  };
}

function buildVoiceTtsConfig(draft: VoiceTtsDraft): Record<string, unknown> {
  const sampleRate = Number.parseInt(draft.sampleRateHz, 10);
  return {
    voiceProfile: draft.voiceProfile.trim() || "neutral-en",
    sampleRateHz: Number.isFinite(sampleRate) && sampleRate >= 8000 ? sampleRate : 24000,
    streamingMode: draft.streamingMode.trim() || "low-latency",
  };
}

function useVoiceTtsCrud(auth: Batch6AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch6CrudState, INITIAL_BATCH6_CRUD_STATE);
  const [draft, setDraft] = useState<VoiceTtsDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch6CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f29");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load voice TTS pipelines.";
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
      const config = buildVoiceTtsConfig(draft);
      try {
        const record = draft.id
          ? await client.update("f29", {
              id: draft.id,
              name: draft.name.trim(),
              status: draft.status,
              config,
              expectedVersion: draft.expectedVersion ?? undefined,
            })
          : await client.create("f29", { name: draft.name.trim(), status: draft.status, config });
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to save voice TTS pipeline.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch6CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f29", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to delete voice TTS pipeline.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface VoiceTtsFormProps {
  draft: VoiceTtsDraft;
  mutating: boolean;
  onChange: (next: VoiceTtsDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function VoiceTtsForm(props: VoiceTtsFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  return (
    <form aria-label="Voice TTS Pipeline Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Pipeline Name
        <input
          aria-label="Pipeline Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Concierge Voice Stream"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Voice Profile
        <select
          aria-label="Voice Profile"
          onChange={(event) => onChange({ ...draft, voiceProfile: event.target.value })}
          value={draft.voiceProfile}>
          <option value="neutral-en">Neutral EN</option>
          <option value="warm-en">Warm EN</option>
          <option value="concise-en">Concise EN</option>
        </select>
      </label>
      <label>
        Sample Rate (Hz)
        <input
          aria-label="Sample Rate Hz"
          min="8000"
          onChange={(event) => onChange({ ...draft, sampleRateHz: event.target.value })}
          type="number"
          value={draft.sampleRateHz}
        />
      </label>
      <label>
        Streaming Mode
        <select
          aria-label="Streaming Mode"
          onChange={(event) => onChange({ ...draft, streamingMode: event.target.value })}
          value={draft.streamingMode}>
          <option value="low-latency">Low Latency</option>
          <option value="balanced">Balanced</option>
          <option value="batch">Batch</option>
        </select>
      </label>
      <label>
        Status
        <select
          aria-label="Pipeline Status"
          onChange={(event) => onChange({ ...draft, status: event.target.value })}
          value={draft.status}>
          <option value="active">Active</option>
          <option value="paused">Paused</option>
          <option value="draft">Draft</option>
        </select>
      </label>
      <div className="alcalen-form-actions">
        <button disabled={mutating} type="submit">
          {draft.id ? "Update TTS Pipeline" : "Create TTS Pipeline"}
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

interface VoiceTtsListProps {
  items: Batch6CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch6CrudRecord) => void;
  onDelete: (record: Batch6CrudRecord) => void;
}

function VoiceTtsList(props: VoiceTtsListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading voice TTS pipelines...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No voice TTS pipelines configured yet.</p>;
  }
  return (
    <ul aria-label="Voice TTS Pipelines" className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong>{" "}
            <span>
              ({record.status}, v{record.version})
            </span>
            <p>
              Voice: {String(record.config.voiceProfile ?? "neutral-en")} | Rate:{" "}
              {String(record.config.sampleRateHz ?? 24000)} Hz | Mode:{" "}
              {String(record.config.streamingMode ?? "low-latency")}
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

function VoiceTtsCrudPanel(props: VoiceTtsCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useVoiceTtsCrud(props.auth);

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F29 Voice Synthesis and TTS Pipelines"
      className="alcalen-crud-panel"
      data-endpoint={VOICE_TTS_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F29: Voice Synthesis & TTS Pipelines"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Voice TTS control plane healthy
        </p>
      )}
      <VoiceTtsForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <VoiceTtsList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { VOICE_TTS_ENDPOINT, VoiceTtsCrudPanel };
export type { VoiceTtsCrudPanelProps };
