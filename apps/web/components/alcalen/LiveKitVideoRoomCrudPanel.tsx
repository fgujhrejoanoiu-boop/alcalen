"use client";

import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import type { Batch10AuthConfig, Batch10CrudRecord } from "./AlcalenBatch10CrudClient";
import {
  BATCH10_ENDPOINTS,
  createBatch10CrudClient,
  INITIAL_BATCH10_CRUD_STATE,
  reduceBatch10CrudState,
} from "./AlcalenBatch10CrudClient";
import { AlcalenPanelChrome } from "./AlcalenPanelChrome";

const LIVEKIT_VIDEO_ROOM_ENDPOINT = BATCH10_ENDPOINTS.f50;

interface LiveKitVideoRoomCrudPanelProps {
  auth: Batch10AuthConfig;
}

interface LiveKitVideoRoomDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  roomPreset: string;
  maxParticipants: string;
  recordingPolicy: string;
}

const EMPTY_DRAFT: LiveKitVideoRoomDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  roomPreset: "standard-hd",
  maxParticipants: "12",
  recordingPolicy: "opt-in",
};

function draftFromRecord(record: Batch10CrudRecord): LiveKitVideoRoomDraft {
  const roomPreset =
    typeof record.config.roomPreset === "string" ? record.config.roomPreset : EMPTY_DRAFT.roomPreset;
  const maxParticipants =
    typeof record.config.maxParticipants === "number" || typeof record.config.maxParticipants === "string"
      ? String(record.config.maxParticipants)
      : EMPTY_DRAFT.maxParticipants;
  const recordingPolicy =
    typeof record.config.recordingPolicy === "string"
      ? record.config.recordingPolicy
      : EMPTY_DRAFT.recordingPolicy;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    roomPreset,
    maxParticipants,
    recordingPolicy,
  };
}

function buildLiveKitVideoRoomConfig(draft: LiveKitVideoRoomDraft): Record<string, unknown> {
  const parsedMax = Number(draft.maxParticipants);
  const maxParticipants = Number.isFinite(parsedMax) && parsedMax > 0 ? parsedMax : 12;
  return {
    roomPreset: draft.roomPreset.trim() || "standard-hd",
    maxParticipants,
    recordingPolicy: draft.recordingPolicy.trim() || "opt-in",
  };
}

function useLiveKitVideoRoomCrud(auth: Batch10AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch10CrudState, INITIAL_BATCH10_CRUD_STATE);
  const [draft, setDraft] = useState<LiveKitVideoRoomDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch10CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f50");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load LiveKit video room configs.";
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
      const config = buildLiveKitVideoRoomConfig(draft);
      try {
        const record = draft.id
          ? await client.update("f50", {
              id: draft.id,
              name: draft.name.trim(),
              status: draft.status,
              config,
              expectedVersion: draft.expectedVersion ?? undefined,
            })
          : await client.create("f50", { name: draft.name.trim(), status: draft.status, config });
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to save LiveKit video room config.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch10CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f50", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to delete LiveKit video room config.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface LiveKitVideoRoomFormProps {
  draft: LiveKitVideoRoomDraft;
  mutating: boolean;
  onChange: (next: LiveKitVideoRoomDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function LiveKitVideoRoomForm(props: LiveKitVideoRoomFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  return (
    <form aria-label="LiveKit Video Room Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Room Config Name
        <input
          aria-label="Room Config Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Client Discovery Embed Room"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Room Preset
        <select
          aria-label="Room Preset"
          onChange={(event) => onChange({ ...draft, roomPreset: event.target.value })}
          value={draft.roomPreset}>
          <option value="standard-hd">Standard HD (720p)</option>
          <option value="studio-fhd">Studio FHD (1080p)</option>
          <option value="audio-only">Audio Only</option>
        </select>
      </label>
      <label>
        Max Participants
        <input
          aria-label="Max Participants"
          onChange={(event) => onChange({ ...draft, maxParticipants: event.target.value })}
          placeholder="12"
          type="text"
          value={draft.maxParticipants}
        />
      </label>
      <label>
        Recording Policy
        <select
          aria-label="Recording Policy"
          onChange={(event) => onChange({ ...draft, recordingPolicy: event.target.value })}
          value={draft.recordingPolicy}>
          <option value="opt-in">Opt-In</option>
          <option value="auto-record">Auto Record</option>
          <option value="disabled">Disabled</option>
        </select>
      </label>
      <label>
        Status
        <select
          aria-label="Room Config Status"
          onChange={(event) => onChange({ ...draft, status: event.target.value })}
          value={draft.status}>
          <option value="active">Active</option>
          <option value="paused">Paused</option>
          <option value="draft">Draft</option>
        </select>
      </label>
      <div className="alcalen-form-actions">
        <button disabled={mutating} type="submit">
          {draft.id ? "Update Room Config" : "Create Room Config"}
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

interface LiveKitVideoRoomListProps {
  items: Batch10CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch10CrudRecord) => void;
  onDelete: (record: Batch10CrudRecord) => void;
}

function LiveKitVideoRoomList(props: LiveKitVideoRoomListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading LiveKit video room configs...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No LiveKit video room configs configured yet.</p>;
  }
  return (
    <ul aria-label="LiveKit Video Room Configs" className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong>{" "}
            <span>
              ({record.status}, v{record.version})
            </span>
            <p>
              Preset: {String(record.config.roomPreset ?? "standard-hd")} | Max:{" "}
              {String(record.config.maxParticipants ?? 12)} | Recording:{" "}
              {String(record.config.recordingPolicy ?? "opt-in")}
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

function LiveKitVideoRoomCrudPanel(props: LiveKitVideoRoomCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useLiveKitVideoRoomCrud(
    props.auth
  );

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F50 Native R27 LiveKit Video Room Embed"
      className="alcalen-crud-panel"
      data-endpoint={LIVEKIT_VIDEO_ROOM_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F50: Native R27 LiveKit Video Room Embed"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          LiveKit video room embed healthy
        </p>
      )}
      <LiveKitVideoRoomForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <LiveKitVideoRoomList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { LIVEKIT_VIDEO_ROOM_ENDPOINT, LiveKitVideoRoomCrudPanel };
export type { LiveKitVideoRoomCrudPanelProps };
