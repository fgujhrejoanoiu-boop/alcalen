"use client";

import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import type { Batch14AuthConfig, Batch14CrudRecord } from "./AlcalenBatch14CrudClient";
import {
  BATCH14_ENDPOINTS,
  createBatch14CrudClient,
  INITIAL_BATCH14_CRUD_STATE,
  reduceBatch14CrudState,
} from "./AlcalenBatch14CrudClient";
import { AlcalenPanelChrome } from "./AlcalenPanelChrome";

const CUSTOM_DOMAIN_MAILER_ENDPOINT = BATCH14_ENDPOINTS.f70;

interface CustomDomainMailerCrudPanelProps {
  auth: Batch14AuthConfig;
}

interface CustomDomainMailerDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  senderDomain: string;
  dkimSelector: string;
  enforceDmarcReject: boolean;
}

const EMPTY_DRAFT: CustomDomainMailerDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  senderDomain: "mail.example.com",
  dkimSelector: "alcalen1",
  enforceDmarcReject: true,
};

function draftFromRecord(record: Batch14CrudRecord): CustomDomainMailerDraft {
  const senderDomain =
    typeof record.config.senderDomain === "string" ? record.config.senderDomain : EMPTY_DRAFT.senderDomain;
  const dkimSelector =
    typeof record.config.dkimSelector === "string" ? record.config.dkimSelector : EMPTY_DRAFT.dkimSelector;
  const enforceDmarcReject =
    typeof record.config.enforceDmarcReject === "boolean"
      ? record.config.enforceDmarcReject
      : EMPTY_DRAFT.enforceDmarcReject;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    senderDomain,
    dkimSelector,
    enforceDmarcReject,
  };
}

function buildCustomDomainMailerConfig(draft: CustomDomainMailerDraft): Record<string, unknown> {
  return {
    senderDomain: draft.senderDomain.trim() || "mail.example.com",
    dkimSelector: draft.dkimSelector.trim() || "alcalen1",
    enforceDmarcReject: draft.enforceDmarcReject,
  };
}

function useCustomDomainMailerCrud(auth: Batch14AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch14CrudState, INITIAL_BATCH14_CRUD_STATE);
  const [draft, setDraft] = useState<CustomDomainMailerDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch14CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f70");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to load custom domain mailer policies.";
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
      const config = buildCustomDomainMailerConfig(draft);
      try {
        let record: Batch14CrudRecord;
        if (draft.id) {
          record = await client.update("f70", {
            id: draft.id,
            name: draft.name.trim(),
            status: draft.status,
            config,
            expectedVersion: draft.expectedVersion ?? undefined,
          });
        } else {
          record = await client.create("f70", {
            name: draft.name.trim(),
            status: draft.status,
            config,
          });
        }
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to save custom domain mailer policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch14CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f70", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to delete custom domain mailer policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface CustomDomainMailerFormProps {
  draft: CustomDomainMailerDraft;
  mutating: boolean;
  onChange: (next: CustomDomainMailerDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function CustomDomainMailerForm(props: CustomDomainMailerFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  const submitLabel = draft.id ? "Update Domain Mailer" : "Create Domain Mailer";
  return (
    <form aria-label="Custom Domain Mailer Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Mailer Policy Name
        <input
          aria-label="Mailer Policy Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Enterprise Branded Mailer"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Sender Domain
        <input
          aria-label="Sender Domain"
          onChange={(event) => onChange({ ...draft, senderDomain: event.target.value })}
          placeholder="mail.example.com"
          type="text"
          value={draft.senderDomain}
        />
      </label>
      <label>
        DKIM Selector
        <input
          aria-label="DKIM Selector"
          onChange={(event) => onChange({ ...draft, dkimSelector: event.target.value })}
          placeholder="alcalen1"
          type="text"
          value={draft.dkimSelector}
        />
      </label>
      <label>
        <input
          aria-label="Enforce DMARC Reject"
          checked={draft.enforceDmarcReject}
          onChange={(event) => onChange({ ...draft, enforceDmarcReject: event.target.checked })}
          type="checkbox"
        />
        Enforce DMARC Reject
      </label>
      <label>
        Status
        <select
          aria-label="Custom Domain Mailer Status"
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

interface CustomDomainMailerListProps {
  items: Batch14CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch14CrudRecord) => void;
  onDelete: (record: Batch14CrudRecord) => void;
}

function CustomDomainMailerList(props: CustomDomainMailerListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading custom domain mailer policies...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No custom domain mailer policies configured yet.</p>;
  }
  return (
    <ul aria-label="Custom Domain Mailer Policies" className="alcalen-record-list">
      {props.items.map((record) => {
        const dmarcLabel = record.config.enforceDmarcReject === false ? "Monitor" : "Reject";
        return (
          <li className="alcalen-record-row" key={record.id}>
            <div>
              <strong>{record.name}</strong>{" "}
              <span>
                ({record.status}, v{record.version})
              </span>
              <p>
                Domain: {String(record.config.senderDomain ?? "mail.example.com")} | DKIM:{" "}
                {String(record.config.dkimSelector ?? "alcalen1")} | DMARC: {dmarcLabel}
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

function CustomDomainMailerCrudPanel(props: CustomDomainMailerCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useCustomDomainMailerCrud(
    props.auth
  );

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R19-F70 Custom Domain Mailer"
      className="alcalen-crud-panel"
      data-endpoint={CUSTOM_DOMAIN_MAILER_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R19-F70: Custom Domain Mailer"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Custom domain mailer healthy
        </p>
      )}
      <CustomDomainMailerForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <CustomDomainMailerList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

export { CUSTOM_DOMAIN_MAILER_ENDPOINT, CustomDomainMailerCrudPanel };
export type { CustomDomainMailerCrudPanelProps };
