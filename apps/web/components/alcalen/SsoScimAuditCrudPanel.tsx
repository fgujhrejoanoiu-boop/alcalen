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

const SSO_SCIM_AUDIT_ENDPOINT = BATCH6_ENDPOINTS.f27;

interface SsoScimAuditCrudPanelProps {
  auth: Batch6AuthConfig;
}

interface SsoScimAuditDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  protocol: string;
  retentionDays: string;
  enforcementMode: string;
}

const EMPTY_DRAFT: SsoScimAuditDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  protocol: "saml-2.0",
  retentionDays: "365",
  enforcementMode: "enforce",
};

function draftFromRecord(record: Batch6CrudRecord): SsoScimAuditDraft {
  const protocol = typeof record.config.protocol === "string" ? record.config.protocol : EMPTY_DRAFT.protocol;
  const retentionDays =
    typeof record.config.retentionDays === "number"
      ? String(record.config.retentionDays)
      : EMPTY_DRAFT.retentionDays;
  const enforcementMode =
    typeof record.config.enforcementMode === "string"
      ? record.config.enforcementMode
      : EMPTY_DRAFT.enforcementMode;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    protocol,
    retentionDays,
    enforcementMode,
  };
}

function buildSsoScimAuditConfig(draft: SsoScimAuditDraft): Record<string, unknown> {
  const retention = Number.parseInt(draft.retentionDays, 10);
  return {
    protocol: draft.protocol.trim() || "saml-2.0",
    retentionDays: Number.isFinite(retention) && retention > 0 ? retention : 365,
    enforcementMode: draft.enforcementMode.trim() || "enforce",
  };
}

function useSsoScimAuditCrud(auth: Batch6AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch6CrudState, INITIAL_BATCH6_CRUD_STATE);
  const [draft, setDraft] = useState<SsoScimAuditDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch6CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f27");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load SSO/SCIM audit policies.";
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
      const config = buildSsoScimAuditConfig(draft);
      try {
        const record = draft.id
          ? await client.update("f27", {
              id: draft.id,
              name: draft.name.trim(),
              status: draft.status,
              config,
              expectedVersion: draft.expectedVersion ?? undefined,
            })
          : await client.create("f27", { name: draft.name.trim(), status: draft.status, config });
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to save SSO/SCIM audit policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch6CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f27", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to delete SSO/SCIM audit policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface SsoScimAuditFormProps {
  draft: SsoScimAuditDraft;
  mutating: boolean;
  onChange: (next: SsoScimAuditDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function SsoScimAuditForm(props: SsoScimAuditFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  return (
    <form aria-label="SSO SCIM Audit Policy Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Policy Name
        <input
          aria-label="Policy Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Enterprise SAML Audit"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Protocol
        <select
          aria-label="Identity Protocol"
          onChange={(event) => onChange({ ...draft, protocol: event.target.value })}
          value={draft.protocol}>
          <option value="saml-2.0">SAML 2.0</option>
          <option value="oidc">OIDC</option>
          <option value="scim-2.0">SCIM 2.0</option>
        </select>
      </label>
      <label>
        Retention (days)
        <input
          aria-label="Audit Retention Days"
          min="1"
          onChange={(event) => onChange({ ...draft, retentionDays: event.target.value })}
          type="number"
          value={draft.retentionDays}
        />
      </label>
      <label>
        Enforcement Mode
        <select
          aria-label="Enforcement Mode"
          onChange={(event) => onChange({ ...draft, enforcementMode: event.target.value })}
          value={draft.enforcementMode}>
          <option value="enforce">Enforce</option>
          <option value="monitor">Monitor</option>
          <option value="dry-run">Dry Run</option>
        </select>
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
          {draft.id ? "Update Audit Policy" : "Create Audit Policy"}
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

interface SsoScimAuditListProps {
  items: Batch6CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch6CrudRecord) => void;
  onDelete: (record: Batch6CrudRecord) => void;
}

function SsoScimAuditList(props: SsoScimAuditListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading SSO/SCIM audit policies...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No SSO/SCIM audit policies configured yet.</p>;
  }
  return (
    <ul aria-label="SSO SCIM Audit Policies" className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong>{" "}
            <span>
              ({record.status}, v{record.version})
            </span>
            <p>
              Protocol: {String(record.config.protocol ?? "saml-2.0")} | Retention:{" "}
              {String(record.config.retentionDays ?? 365)}d | Mode:{" "}
              {String(record.config.enforcementMode ?? "enforce")}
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

function SsoScimAuditCrudPanel(props: SsoScimAuditCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useSsoScimAuditCrud(props.auth);

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F27 SSO, SCIM and Audit Governance"
      className="alcalen-crud-panel"
      data-endpoint={SSO_SCIM_AUDIT_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F27: SSO, SCIM & Audit Governance"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          SSO & SCIM audit control plane healthy
        </p>
      )}
      <SsoScimAuditForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <SsoScimAuditList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { SSO_SCIM_AUDIT_ENDPOINT, SsoScimAuditCrudPanel };
export type { SsoScimAuditCrudPanelProps };
