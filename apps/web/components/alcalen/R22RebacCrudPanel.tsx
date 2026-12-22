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
import { BookingWorkspace, field, InputField, type TeamScope } from "./BookingWorkspace";

const R22_REBAC_ENDPOINT = "/api/v2/alcalen/r22-authzed-rebac-tenant-isolation";

interface R22RebacCrudPanelProps {
  authToken?: string;
}

interface RebacDraft {
  id: string | null;
  name: string;
  status: string;
  tenantId: string;
  relation: string;
  resourceNamespace: string;
}

const EMPTY_DRAFT: RebacDraft = {
  id: null,
  name: "",
  status: "active",
  tenantId: "tenant-default",
  relation: "owner",
  resourceNamespace: "alcalen/booking",
};

function draftFromRecord(record: AlcalenCrudRecord): RebacDraft {
  const tenantId = typeof record.config.tenantId === "string" ? record.config.tenantId : EMPTY_DRAFT.tenantId;
  const relation = typeof record.config.relation === "string" ? record.config.relation : EMPTY_DRAFT.relation;
  const resourceNamespace =
    typeof record.config.resourceNamespace === "string"
      ? record.config.resourceNamespace
      : EMPTY_DRAFT.resourceNamespace;
  return {
    id: record.id,
    name: record.name,
    status: record.status,
    tenantId,
    relation,
    resourceNamespace,
  };
}

function useR22RebacCrud(authToken?: string) {
  const [state, dispatch] = useReducer(reduceCrudState, INITIAL_CRUD_STATE);
  const [draft, setDraft] = useState<RebacDraft>(EMPTY_DRAFT);

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await fetchCrudList(R22_REBAC_ENDPOINT, authToken);
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load ReBAC isolation policies.";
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
          R22_REBAC_ENDPOINT,
          {
            id: draft.id ?? undefined,
            name: draft.name.trim(),
            status: draft.status,
            config: {
              tenantId: draft.tenantId.trim() || "tenant-default",
              relation: draft.relation,
              resourceNamespace: draft.resourceNamespace.trim() || "alcalen/booking",
            },
          },
          authToken
        );
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to save ReBAC isolation policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [authToken, draft]
  );

  const handleDelete = useCallback(
    async (id: string) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await deleteCrudRecord(R22_REBAC_ENDPOINT, id, authToken);
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id });
        if (draft.id === id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to delete ReBAC isolation policy.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [authToken, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface RebacFormProps {
  draft: RebacDraft;
  mutating: boolean;
  onChange: (next: RebacDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function RebacForm(props: RebacFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  return (
    <form className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Policy Name
        <input
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Tenant Boundary Enforcement"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Tenant ID
        <input
          onChange={(event) => onChange({ ...draft, tenantId: event.target.value })}
          type="text"
          value={draft.tenantId}
        />
      </label>
      <label>
        Resource Namespace
        <input
          onChange={(event) => onChange({ ...draft, resourceNamespace: event.target.value })}
          type="text"
          value={draft.resourceNamespace}
        />
      </label>
      <label>
        Relation
        <select
          onChange={(event) => onChange({ ...draft, relation: event.target.value })}
          value={draft.relation}>
          <option value="owner">Owner</option>
          <option value="editor">Editor</option>
          <option value="viewer">Viewer</option>
          <option value="auditor">Auditor</option>
        </select>
      </label>
      <label>
        Status
        <select onChange={(event) => onChange({ ...draft, status: event.target.value })} value={draft.status}>
          <option value="active">Active</option>
          <option value="enforced">Enforced</option>
          <option value="paused">Paused</option>
        </select>
      </label>
      <div className="alcalen-form-actions">
        <button disabled={mutating} type="submit">
          {draft.id ? "Update Policy" : "Create Policy"}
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

interface RebacListProps {
  items: AlcalenCrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: AlcalenCrudRecord) => void;
  onDelete: (id: string) => void;
}

function RebacList(props: RebacListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p>Loading AuthZed ReBAC policies...</p>;
  }
  if (props.items.length === 0) {
    return <p>No ReBAC tenant isolation policies configured yet.</p>;
  }
  return (
    <ul className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong> <span>({record.status})</span>
            <p>
              {String(record.config.tenantId ?? "tenant-default")} ·{" "}
              {String(record.config.resourceNamespace ?? "alcalen/booking")}#
              {String(record.config.relation ?? "owner")}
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

function R22RebacCrudPanel(props: R22RebacCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useR22RebacCrud(
    props.authToken
  );

  return (
    <section className="alcalen-crud-panel" data-endpoint={R22_REBAC_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F09: AuthZed ReBAC Tenant Isolation"
      />
      <RebacForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <RebacList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(id) => void handleDelete(id)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

function R22RebacCrudPanelWorkspace(scope: TeamScope) {
  return (
    <BookingWorkspace
      scope={scope}
      spec={{
        slug: "rebac",
        title: "Team permissions",
        description:
          "Record or revoke a relationship for an accepted team member. This does not change their team membership role.",
        submit: "Record permission",
        fields: (
          <>
            <InputField name="user" label="Member ID or me" maxLength={10} />
            <label className="grid gap-2 font-medium text-sm">
              Permission
              <select
                className="rounded-md border border-default bg-default px-3 py-2 font-normal"
                name="relation">
                <option value="viewer">Viewer</option>
                <option value="editor">Editor</option>
                <option value="auditor">Auditor</option>
                <option value="admin">Administrator</option>
                <option value="owner">Owner</option>
              </select>
            </label>
          </>
        ),
        payload: (form) => {
          const id = field(form, "user");
          if (id !== "me" && (!/^[1-9]\d{0,9}$/.test(id) || Number(id) > 2147483647))
            throw Error("Use a positive user ID or me.");
          return {
            subjectType: "user",
            subjectId: id === "me" ? id : "user-" + id,
            relation: field(form, "relation"),
            objectType: "team",
            objectId: "team-" + scope.teamId,
          };
        },
        summary: (data) => String(data.tupleString),
        edit: (item) =>
          item.status === "REVOKED" ? null : { label: "Revoke permission", changes: { status: "REVOKED" } },
        removeLabel: "Remove relationship",
      }}
    />
  );
}
export { R22RebacCrudPanelWorkspace };

export { R22_REBAC_ENDPOINT, R22RebacCrudPanel };
export type { R22RebacCrudPanelProps };
