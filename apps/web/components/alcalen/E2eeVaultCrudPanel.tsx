"use client";

import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import type { Batch4AuthConfig, Batch4CrudRecord } from "./AlcalenBatch4CrudClient";
import {
  BATCH4_ENDPOINTS,
  createBatch4CrudClient,
  INITIAL_BATCH4_CRUD_STATE,
  reduceBatch4CrudState,
} from "./AlcalenBatch4CrudClient";
import { AlcalenPanelChrome } from "./AlcalenPanelChrome";

const E2EE_VAULT_ENDPOINT = BATCH4_ENDPOINTS.f18;

interface E2eeVaultCrudPanelProps {
  auth: Batch4AuthConfig;
}

interface E2eeVaultDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  cipherSuite: string;
  kdfProfile: string;
  rotationIntervalDays: string;
}

const EMPTY_DRAFT: E2eeVaultDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  cipherSuite: "AES-256-GCM",
  kdfProfile: "argon2id",
  rotationIntervalDays: "90",
};

function draftFromRecord(record: Batch4CrudRecord): E2eeVaultDraft {
  const cipherSuite =
    typeof record.config.cipherSuite === "string" ? record.config.cipherSuite : EMPTY_DRAFT.cipherSuite;
  const kdfProfile =
    typeof record.config.kdfProfile === "string" ? record.config.kdfProfile : EMPTY_DRAFT.kdfProfile;
  const rotationIntervalDays =
    typeof record.config.rotationIntervalDays === "number"
      ? String(record.config.rotationIntervalDays)
      : EMPTY_DRAFT.rotationIntervalDays;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    cipherSuite,
    kdfProfile,
    rotationIntervalDays,
  };
}

function buildVaultConfig(draft: E2eeVaultDraft): Record<string, unknown> {
  return {
    cipherSuite: draft.cipherSuite,
    kdfProfile: draft.kdfProfile,
    rotationIntervalDays: Number(draft.rotationIntervalDays) || 90,
  };
}

function useE2eeVaultCrud(auth: Batch4AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch4CrudState, INITIAL_BATCH4_CRUD_STATE);
  const [draft, setDraft] = useState<E2eeVaultDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch4CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f18");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load E2EE vault key policies.";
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
      const config = buildVaultConfig(draft);
      try {
        const record = draft.id
          ? await client.update("f18", {
              id: draft.id,
              name: draft.name.trim(),
              status: draft.status,
              config,
              expectedVersion: draft.expectedVersion ?? undefined,
            })
          : await client.create("f18", { name: draft.name.trim(), status: draft.status, config });
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to save E2EE vault policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch4CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f18", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to delete E2EE vault policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface E2eeVaultFormProps {
  draft: E2eeVaultDraft;
  mutating: boolean;
  onChange: (next: E2eeVaultDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function E2eeVaultForm(props: E2eeVaultFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  return (
    <form aria-label="E2EE Vault Key Policy Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Vault Policy Name
        <input
          aria-label="Vault Policy Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Patient Notes Zero-Knowledge Vault"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Cipher Suite
        <select
          aria-label="Cipher Suite"
          onChange={(event) => onChange({ ...draft, cipherSuite: event.target.value })}
          value={draft.cipherSuite}>
          <option value="AES-256-GCM">AES-256-GCM</option>
          <option value="XChaCha20-Poly1305">XChaCha20-Poly1305</option>
        </select>
      </label>
      <label>
        KDF Profile
        <select
          aria-label="KDF Profile"
          onChange={(event) => onChange({ ...draft, kdfProfile: event.target.value })}
          value={draft.kdfProfile}>
          <option value="argon2id">Argon2id</option>
          <option value="pbkdf2-sha256">PBKDF2-SHA256</option>
        </select>
      </label>
      <label>
        Key Rotation (days)
        <input
          aria-label="Key Rotation in Days"
          min="7"
          onChange={(event) => onChange({ ...draft, rotationIntervalDays: event.target.value })}
          step="1"
          type="number"
          value={draft.rotationIntervalDays}
        />
      </label>
      <label>
        Status
        <select
          aria-label="Vault Status"
          onChange={(event) => onChange({ ...draft, status: event.target.value })}
          value={draft.status}>
          <option value="active">Active</option>
          <option value="rotating">Rotating</option>
          <option value="sealed">Sealed</option>
        </select>
      </label>
      <div className="alcalen-form-actions">
        <button disabled={mutating} type="submit">
          {draft.id ? "Update Vault Policy" : "Create Vault Policy"}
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

interface E2eeVaultListProps {
  items: Batch4CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch4CrudRecord) => void;
  onDelete: (record: Batch4CrudRecord) => void;
}

function E2eeVaultList(props: E2eeVaultListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading zero-knowledge E2EE vault policies...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No zero-knowledge E2EE vault policies configured yet.</p>;
  }
  return (
    <ul aria-label="E2EE Vault Key Policies" className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong>{" "}
            <span>
              ({record.status}, v{record.version})
            </span>
            <p>
              Cipher: {String(record.config.cipherSuite ?? "AES-256-GCM")} | KDF:{" "}
              {String(record.config.kdfProfile ?? "argon2id")} | Rotation:{" "}
              {String(record.config.rotationIntervalDays ?? 90)}d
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

function E2eeVaultCrudPanel(props: E2eeVaultCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useE2eeVaultCrud(props.auth);

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F18 Zero-Knowledge E2EE Vault"
      className="alcalen-crud-panel"
      data-endpoint={E2EE_VAULT_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F18: R08 Zero-Knowledge AES-256-GCM E2EE Vault"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Zero-knowledge vault envelope healthy
        </p>
      )}
      <E2eeVaultForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <E2eeVaultList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { E2EE_VAULT_ENDPOINT, E2eeVaultCrudPanel };
export type { E2eeVaultCrudPanelProps };
