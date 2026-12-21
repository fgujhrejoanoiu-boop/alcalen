"use client";

import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useReducer, useState } from "react";
import type { AlcalenCrudRecord } from "./AlcalenBatch2CrudClient";
import {
  deleteCrudRecord,
  fetchCrudList,
  INITIAL_CRUD_STATE,
  mutateCrudRecord,
  reduceCrudState,
} from "./AlcalenBatch2CrudClient";
import { AlcalenPanelChrome } from "./AlcalenPanelChrome";

const EMBEDDABLE_SDK_ENDPOINT = "/api/v2/alcalen/embeddable-white-label-booking-sdk";

interface EmbeddableSdkCrudPanelProps {
  authToken?: string;
}

interface EmbedSdkDraft {
  id: string | null;
  name: string;
  status: string;
  brandDomain: string;
  primaryColor: string;
  layoutMode: string;
}

const EMPTY_DRAFT: EmbedSdkDraft = {
  id: null,
  name: "",
  status: "active",
  brandDomain: "booking.example.com",
  primaryColor: "#111827",
  layoutMode: "inline",
};

function draftFromRecord(record: AlcalenCrudRecord): EmbedSdkDraft {
  const brandDomain =
    typeof record.config.brandDomain === "string" ? record.config.brandDomain : EMPTY_DRAFT.brandDomain;
  const primaryColor =
    typeof record.config.primaryColor === "string" ? record.config.primaryColor : EMPTY_DRAFT.primaryColor;
  const layoutMode =
    typeof record.config.layoutMode === "string" ? record.config.layoutMode : EMPTY_DRAFT.layoutMode;
  return {
    id: record.id,
    name: record.name,
    status: record.status,
    brandDomain,
    primaryColor,
    layoutMode,
  };
}

function useEmbeddableSdkCrud(authToken?: string) {
  const [state, dispatch] = useReducer(reduceCrudState, INITIAL_CRUD_STATE);
  const [draft, setDraft] = useState<EmbedSdkDraft>(EMPTY_DRAFT);

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await fetchCrudList(EMBEDDABLE_SDK_ENDPOINT, authToken);
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load embed SDK configs.";
      dispatch({ type: "LOAD_ERROR", message });
    }
  }, [authToken]);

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
      try {
        const record = await mutateCrudRecord(
          EMBEDDABLE_SDK_ENDPOINT,
          {
            id: draft.id ?? undefined,
            name: draft.name.trim(),
            status: draft.status,
            config: {
              brandDomain: draft.brandDomain.trim(),
              primaryColor: draft.primaryColor.trim() || "#111827",
              layoutMode: draft.layoutMode,
            },
          },
          authToken
        );
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to save embed SDK config.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [authToken, draft]
  );

  const handleDelete = useCallback(
    async (id: string) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await deleteCrudRecord(EMBEDDABLE_SDK_ENDPOINT, id, authToken);
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id });
        if (draft.id === id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to delete embed SDK config.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [authToken, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface EmbedSdkFormProps {
  draft: EmbedSdkDraft;
  mutating: boolean;
  onChange: (next: EmbedSdkDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function EmbedSdkForm(props: EmbedSdkFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  return (
    <form className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Widget Profile Name
        <input
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Enterprise White-Label Embed"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Brand Domain
        <input
          onChange={(event) => onChange({ ...draft, brandDomain: event.target.value })}
          type="text"
          value={draft.brandDomain}
        />
      </label>
      <label>
        Primary Color
        <input
          onChange={(event) => onChange({ ...draft, primaryColor: event.target.value })}
          type="text"
          value={draft.primaryColor}
        />
      </label>
      <label>
        Layout Mode
        <select
          onChange={(event) => onChange({ ...draft, layoutMode: event.target.value })}
          value={draft.layoutMode}>
          <option value="inline">Inline</option>
          <option value="popup">Popup</option>
          <option value="floating">Floating Button</option>
        </select>
      </label>
      <label>
        Status
        <select onChange={(event) => onChange({ ...draft, status: event.target.value })} value={draft.status}>
          <option value="active">Active</option>
          <option value="paused">Paused</option>
          <option value="draft">Draft</option>
        </select>
      </label>
      <div className="alcalen-form-actions">
        <button disabled={mutating} type="submit">
          {draft.id ? "Update Widget" : "Create Widget"}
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

interface EmbedSdkListProps {
  items: AlcalenCrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: AlcalenCrudRecord) => void;
  onDelete: (id: string) => void;
}

function EmbedSdkList(props: EmbedSdkListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p>Loading embeddable SDK profiles...</p>;
  }
  if (props.items.length === 0) {
    return <p>No embeddable SDK profiles configured yet.</p>;
  }
  return (
    <ul className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong> <span>({record.status})</span>
            <p>
              {String(record.config.brandDomain ?? "custom-domain")} ·{" "}
              {String(record.config.layoutMode ?? "inline")}
            </p>
          </div>
          <div className="alcalen-row-actions">
            <button disabled={props.mutating} onClick={() => props.onEdit(record)} type="button">
              Edit
            </button>
            <button disabled={props.mutating} onClick={() => props.onDelete(record.id)} type="button">
              Delete
            </button>
          </div>
        </li>
      ))}
    </ul>
  );
}

function EmbeddableSdkCrudPanel(props: EmbeddableSdkCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useEmbeddableSdkCrud(
    props.authToken
  );

  return (
    <section className="alcalen-crud-panel" data-endpoint={EMBEDDABLE_SDK_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F07: Embeddable White-Label Booking SDK"
      />
      <EmbedSdkForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <EmbedSdkList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(id) => void handleDelete(id)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { EMBEDDABLE_SDK_ENDPOINT, EmbeddableSdkCrudPanel };
export type { EmbeddableSdkCrudPanelProps };
