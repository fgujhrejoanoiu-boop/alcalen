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
import { BookingWorkspace, field, InputField, type TeamScope } from "./BookingWorkspace";

const SDK_V1_ENDPOINT = BATCH4_ENDPOINTS.f16;

interface SdkV1CrudPanelProps {
  auth: Batch4AuthConfig;
}

interface SdkV1Draft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  sdkTarget: string;
  apiVersion: string;
  freezeMode: string;
}

const EMPTY_DRAFT: SdkV1Draft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  sdkTarget: "typescript",
  apiVersion: "1.0.0",
  freezeMode: "strict",
};

function draftFromRecord(record: Batch4CrudRecord): SdkV1Draft {
  const sdkTarget =
    typeof record.config.sdkTarget === "string" ? record.config.sdkTarget : EMPTY_DRAFT.sdkTarget;
  const apiVersion =
    typeof record.config.apiVersion === "string" ? record.config.apiVersion : EMPTY_DRAFT.apiVersion;
  const freezeMode =
    typeof record.config.freezeMode === "string" ? record.config.freezeMode : EMPTY_DRAFT.freezeMode;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    sdkTarget,
    apiVersion,
    freezeMode,
  };
}

function buildSdkV1Config(draft: SdkV1Draft): Record<string, unknown> {
  return {
    sdkTarget: draft.sdkTarget.trim() || "typescript",
    apiVersion: draft.apiVersion.trim() || "1.0.0",
    freezeMode: draft.freezeMode,
  };
}

function useSdkV1Crud(auth: Batch4AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch4CrudState, INITIAL_BATCH4_CRUD_STATE);
  const [draft, setDraft] = useState<SdkV1Draft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch4CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f16");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load SDK v1.0 releases.";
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
      const config = buildSdkV1Config(draft);
      try {
        const record = draft.id
          ? await client.update("f16", {
              id: draft.id,
              name: draft.name.trim(),
              status: draft.status,
              config,
              expectedVersion: draft.expectedVersion ?? undefined,
            })
          : await client.create("f16", { name: draft.name.trim(), status: draft.status, config });
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to save SDK v1.0 release.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch4CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f16", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to delete SDK v1.0 release.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface SdkV1FormProps {
  draft: SdkV1Draft;
  mutating: boolean;
  onChange: (next: SdkV1Draft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function SdkV1Form(props: SdkV1FormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  return (
    <form aria-label="SDK v1.0 Release Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Release Name
        <input
          aria-label="Release Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Alcalen TypeScript OpenAPI v1.0"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        SDK Target
        <select
          aria-label="SDK Target"
          onChange={(event) => onChange({ ...draft, sdkTarget: event.target.value })}
          value={draft.sdkTarget}>
          <option value="typescript">TypeScript (OpenAPI)</option>
          <option value="python">Python (OpenAPI)</option>
          <option value="go">Go (gRPC)</option>
          <option value="grpc-proto">Protobuf Contract</option>
        </select>
      </label>
      <label>
        API Version
        <input
          aria-label="API Version"
          onChange={(event) => onChange({ ...draft, apiVersion: event.target.value })}
          placeholder="1.0.0"
          type="text"
          value={draft.apiVersion}
        />
      </label>
      <label>
        Freeze Mode
        <select
          aria-label="Freeze Mode"
          onChange={(event) => onChange({ ...draft, freezeMode: event.target.value })}
          value={draft.freezeMode}>
          <option value="strict">Strict Frozen</option>
          <option value="compatible">Additive Compatible</option>
        </select>
      </label>
      <label>
        Status
        <select
          aria-label="Release Status"
          onChange={(event) => onChange({ ...draft, status: event.target.value })}
          value={draft.status}>
          <option value="active">Active</option>
          <option value="deprecated">Deprecated</option>
          <option value="draft">Draft</option>
        </select>
      </label>
      <div className="alcalen-form-actions">
        <button disabled={mutating} type="submit">
          {draft.id ? "Update SDK Release" : "Create SDK Release"}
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

interface SdkV1ListProps {
  items: Batch4CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch4CrudRecord) => void;
  onDelete: (record: Batch4CrudRecord) => void;
}

function SdkV1List(props: SdkV1ListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading frozen v1.0 SDK releases...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No frozen v1.0 SDK releases configured yet.</p>;
  }
  return (
    <ul aria-label="Frozen SDK v1.0 Releases" className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong>{" "}
            <span>
              ({record.status}, v{record.version})
            </span>
            <p>
              Target: {String(record.config.sdkTarget ?? "typescript")} | API:{" "}
              {String(record.config.apiVersion ?? "1.0.0")} | Freeze:{" "}
              {String(record.config.freezeMode ?? "strict")}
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

function SdkV1CrudPanel(props: SdkV1CrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useSdkV1Crud(props.auth);

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F16 OpenAPI and gRPC SDK v1.0"
      className="alcalen-crud-panel"
      data-endpoint={SDK_V1_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F16: Frozen v1.0 OpenAPI & gRPC SDKs"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          SDK contract registry healthy
        </p>
      )}
      <SdkV1Form
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <SdkV1List
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

function SdkV1CrudPanelWorkspace(scope: TeamScope) {
  return (
    <BookingWorkspace
      scope={scope}
      spec={{
        slug: "sdk-v1",
        title: "SDK manifests",
        description:
          "Review a v1 contract against the recorded changes and measured overhead. Revoking the manifest clears its scopes and signature.",
        submit: "Register manifest",
        fields: (
          <>
            <label className="grid gap-2 font-medium text-sm">
              SDK language
              <select
                className="rounded-md border border-default bg-default px-3 py-2 font-normal"
                name="language">
                <option value="typescript">TypeScript</option>
                <option value="python">Python</option>
                <option value="go">Go</option>
                <option value="java">Java</option>
              </select>
            </label>
            <label className="grid gap-2 font-medium text-sm">
              Protocol
              <select
                className="rounded-md border border-default bg-default px-3 py-2 font-normal"
                name="protocol">
                <option value="dual">OpenAPI and gRPC</option>
                <option value="openapi">OpenAPI</option>
                <option value="grpc">gRPC</option>
              </select>
            </label>
            <InputField label="Specification ID" name="spec" minLength={2} maxLength={128} />
            <InputField label="Schema revision" name="revision" minLength={2} maxLength={128} />
            <InputField label="API scopes" name="scopes" placeholder="bookings:read, bookings:write" />
            <InputField label="Detected breaking changes" name="breaks" type="number" min={0} />
            <InputField label="Gateway overhead in ms" name="latency" type="number" min={0} step="any" />
          </>
        ),
        payload: (form) => {
          const scopes = field(form, "scopes")
            .split(",")
            .map((s) => s.trim());
          if (scopes.some((s) => !/^[a-z0-9_.-]+:[a-z0-9_.-]+$/.test(s)))
            throw Error("Use comma-separated scopes such as bookings:read.");
          return {
            sdkLanguage: field(form, "language"),
            protocol: field(form, "protocol"),
            schemaSpecId: field(form, "spec"),
            schemaRevision: field(form, "revision"),
            apiKeyScopes: scopes,
            breakingChangesCount: Number(field(form, "breaks")),
            gatewayOverheadMs: Number(field(form, "latency")),
          };
        },
        summary: (data) =>
          [
            data.schemaSpecId,
            data.schemaRevision,
            data.sdkLanguage,
            data.compatibilityStatus,
            Array.isArray(data.apiKeyScopes) && data.apiKeyScopes.length
              ? data.apiKeyScopes.join(", ")
              : "No active scopes",
          ].join(" · "),
        edit: (item) =>
          item.status === "REVOKED" ? null : { label: "Revoke manifest", changes: { status: "REVOKED" } },
        removeLabel: "Remove manifest",
      }}
    />
  );
}
export { SdkV1CrudPanelWorkspace };

export { SDK_V1_ENDPOINT, SdkV1CrudPanel };
export type { SdkV1CrudPanelProps };
