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

const ONBOARDING_IMPORTER_ENDPOINT = BATCH4_ENDPOINTS.f19;

interface OnboardingImporterCrudPanelProps {
  auth: Batch4AuthConfig;
}

interface OnboardingImporterDraft {
  id: string | null;
  expectedVersion: number | null;
  name: string;
  status: string;
  sourceProvider: string;
  templateSlug: string;
  dryRunOnly: string;
}

const EMPTY_DRAFT: OnboardingImporterDraft = {
  id: null,
  expectedVersion: null,
  name: "",
  status: "active",
  sourceProvider: "calendly",
  templateSlug: "default-booking-funnel",
  dryRunOnly: "false",
};

function draftFromRecord(record: Batch4CrudRecord): OnboardingImporterDraft {
  const sourceProvider =
    typeof record.config.sourceProvider === "string"
      ? record.config.sourceProvider
      : EMPTY_DRAFT.sourceProvider;
  const templateSlug =
    typeof record.config.templateSlug === "string" ? record.config.templateSlug : EMPTY_DRAFT.templateSlug;
  const dryRunOnly =
    typeof record.config.dryRunOnly === "boolean" ? String(record.config.dryRunOnly) : EMPTY_DRAFT.dryRunOnly;
  return {
    id: record.id,
    expectedVersion: record.version,
    name: record.name,
    status: record.status,
    sourceProvider,
    templateSlug,
    dryRunOnly,
  };
}

function buildImporterConfig(draft: OnboardingImporterDraft): Record<string, unknown> {
  return {
    sourceProvider: draft.sourceProvider,
    templateSlug: draft.templateSlug.trim() || EMPTY_DRAFT.templateSlug,
    dryRunOnly: draft.dryRunOnly === "true",
  };
}

function useOnboardingImporterCrud(auth: Batch4AuthConfig) {
  const [state, dispatch] = useReducer(reduceBatch4CrudState, INITIAL_BATCH4_CRUD_STATE);
  const [draft, setDraft] = useState<OnboardingImporterDraft>(EMPTY_DRAFT);
  const client = useMemo(
    () => createBatch4CrudClient({ mode: auth.mode, credential: auth.credential }),
    [auth.mode, auth.credential]
  );

  const loadRecords = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    try {
      const result = await client.list("f19");
      dispatch({
        type: "LOAD_SUCCESS",
        items: result.items,
        degradedActive: result.degradedActive,
        degradedMessage: result.degradedMessage,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to load onboarding importer jobs.";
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
      const config = buildImporterConfig(draft);
      try {
        const record = draft.id
          ? await client.update("f19", {
              id: draft.id,
              name: draft.name.trim(),
              status: draft.status,
              config,
              expectedVersion: draft.expectedVersion ?? undefined,
            })
          : await client.create("f19", { name: draft.name.trim(), status: draft.status, config });
        dispatch({ type: "MUTATE_UPSERT_SUCCESS", record });
        setDraft(EMPTY_DRAFT);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to save onboarding importer job.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft]
  );

  const handleDelete = useCallback(
    async (record: Batch4CrudRecord) => {
      dispatch({ type: "MUTATE_START" });
      try {
        await client.remove("f19", record.id, { expectedVersion: record.version });
        dispatch({ type: "MUTATE_DELETE_SUCCESS", id: record.id });
        if (draft.id === record.id) {
          setDraft(EMPTY_DRAFT);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to delete onboarding importer job.";
        dispatch({ type: "MUTATE_ERROR", message });
      }
    },
    [client, draft.id]
  );

  return { state, draft, setDraft, loadRecords, handleSubmit, handleDelete };
}

interface OnboardingImporterFormProps {
  draft: OnboardingImporterDraft;
  mutating: boolean;
  onChange: (next: OnboardingImporterDraft) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}

function OnboardingImporterForm(props: OnboardingImporterFormProps): ReactElement {
  const { draft, mutating, onChange, onSubmit, onCancel } = props;
  return (
    <form aria-label="Onboarding Importer Job Form" className="alcalen-crud-form" onSubmit={onSubmit}>
      <label>
        Import Job Name
        <input
          aria-label="Import Job Name"
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
          placeholder="Calendly Enterprise Workspace Migration"
          required
          type="text"
          value={draft.name}
        />
      </label>
      <label>
        Source Provider
        <select
          aria-label="Source Provider"
          onChange={(event) => onChange({ ...draft, sourceProvider: event.target.value })}
          value={draft.sourceProvider}>
          <option value="calendly">Calendly</option>
          <option value="google-calendar">Google Calendar</option>
          <option value="ics-feed">ICS Feed</option>
          <option value="csv">CSV Bundle</option>
        </select>
      </label>
      <label>
        Template Slug
        <input
          aria-label="Template Slug"
          onChange={(event) => onChange({ ...draft, templateSlug: event.target.value })}
          placeholder="default-booking-funnel"
          type="text"
          value={draft.templateSlug}
        />
      </label>
      <label>
        Execution Mode
        <select
          aria-label="Execution Mode"
          onChange={(event) => onChange({ ...draft, dryRunOnly: event.target.value })}
          value={draft.dryRunOnly}>
          <option value="false">Apply Import</option>
          <option value="true">Dry-Run Validation</option>
        </select>
      </label>
      <label>
        Status
        <select
          aria-label="Import Job Status"
          onChange={(event) => onChange({ ...draft, status: event.target.value })}
          value={draft.status}>
          <option value="active">Active</option>
          <option value="completed">Completed</option>
          <option value="draft">Draft</option>
        </select>
      </label>
      <div className="alcalen-form-actions">
        <button disabled={mutating} type="submit">
          {draft.id ? "Update Import Job" : "Create Import Job"}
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

interface OnboardingImporterListProps {
  items: Batch4CrudRecord[];
  loading: boolean;
  mutating: boolean;
  onEdit: (record: Batch4CrudRecord) => void;
  onDelete: (record: Batch4CrudRecord) => void;
}

function OnboardingImporterList(props: OnboardingImporterListProps): ReactElement {
  if (props.loading && props.items.length === 0) {
    return <p role="status">Loading onboarding importer jobs...</p>;
  }
  if (props.items.length === 0) {
    return <p role="status">No onboarding importer jobs configured yet.</p>;
  }
  return (
    <ul aria-label="Onboarding Importer Jobs" className="alcalen-record-list">
      {props.items.map((record) => (
        <li className="alcalen-record-row" key={record.id}>
          <div>
            <strong>{record.name}</strong>{" "}
            <span>
              ({record.status}, v{record.version})
            </span>
            <p>
              Provider: {String(record.config.sourceProvider ?? "calendly")} | Template:{" "}
              {String(record.config.templateSlug ?? "default-booking-funnel")} | Mode:{" "}
              {record.config.dryRunOnly ? "dry-run" : "apply"}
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

function OnboardingImporterCrudPanel(props: OnboardingImporterCrudPanelProps): ReactElement {
  const { state, draft, setDraft, loadRecords, handleSubmit, handleDelete } = useOnboardingImporterCrud(
    props.auth
  );

  return (
    <section
      aria-busy={state.loading || state.mutating}
      aria-label="R18-F19 Zero-Friction Importer and Templates"
      className="alcalen-crud-panel"
      data-endpoint={ONBOARDING_IMPORTER_ENDPOINT}>
      <AlcalenPanelChrome
        degradedActive={state.degradedActive}
        degradedMessage={state.degradedMessage}
        errorMessage={state.errorMessage}
        loading={state.loading}
        mutating={state.mutating}
        onRefresh={() => void loadRecords()}
        retryLabel={state.retryLabel}
        title="R18-F19: Zero-Friction Importer & Templates"
      />
      {!state.degradedActive && !state.errorMessage && !state.loading && (
        <p aria-live="polite" className="alcalen-health-status" role="status">
          Onboarding importer templates ready
        </p>
      )}
      <OnboardingImporterForm
        draft={draft}
        mutating={state.mutating}
        onCancel={() => setDraft(EMPTY_DRAFT)}
        onChange={setDraft}
        onSubmit={(event) => void handleSubmit(event)}
      />
      <OnboardingImporterList
        items={state.items}
        loading={state.loading}
        mutating={state.mutating}
        onDelete={(record) => void handleDelete(record)}
        onEdit={(record) => setDraft(draftFromRecord(record))}
      />
    </section>
  );
}

function OnboardingImporterCrudPanelWorkspace(scope: TeamScope) {
  return (
    <BookingWorkspace
      scope={scope}
      spec={{
        slug: "onboarding-importer",
        title: "Import a template",
        description:
          "Stage a provider template for review before it goes live. Staging does not publish booking links.",
        submit: "Stage template",
        fields: (
          <>
            <label className="grid gap-2 font-medium text-sm">
              Source
              <select
                className="rounded-md border border-default bg-default px-3 py-2 font-normal"
                name="provider">
                <option value="calendly">Calendly</option>
                <option value="chilipiper">Chili Piper</option>
                <option value="csv">CSV</option>
                <option value="ics">iCalendar</option>
              </select>
            </label>
            <InputField name="workspace" label="Workspace slug" minLength={2} maxLength={80} />
            <InputField name="timezone" label="Time zone" placeholder="Europe/London" maxLength={80} />
            <InputField name="external" label="Original template ID" maxLength={160} />
            <InputField name="title" label="Template title" maxLength={250} />
            <InputField name="duration" label="Duration in minutes" type="number" min={5} max={480} />
            <InputField
              name="lcp"
              label="Observed page load (LCP in ms)"
              type="number"
              min={0}
              max={30000}
              step="any"
            />
          </>
        ),
        payload: (form) => ({
          workspaceSlug: field(form, "workspace"),
          timezone: field(form, "timezone"),
          sourceProvider: field(form, "provider"),
          stage: "IMPORT",
          completedSteps: ["select_template"],
          lcpMs: Number(field(form, "lcp")),
          importedTemplates: [
            {
              externalId: field(form, "external"),
              title: field(form, "title"),
              durationMinutes: Number(field(form, "duration")),
            },
          ],
        }),
        summary: (data) => (
          <>
            {[
              data.workspaceSlug,
              data.timezone,
              data.stage,
              String(data.importedTemplateCount) + " staged",
            ].join(" · ")}
            {Array.isArray(data.normalizedTemplates) &&
              data.normalizedTemplates.map((entry) => (
                <span key={entry.templateId} className="block font-normal text-sm">
                  {entry.title} · {entry.durationMinutes} min · /{entry.slug}
                </span>
              ))}
          </>
        ),
        edit: (item) =>
          item.status !== "COMPLETED" &&
          item.config.stage === "IMPORT" &&
          Array.isArray(item.config.completedSteps)
            ? { label: "Review templates", changes: { stage: "TEMPLATE_PREVIEW" } }
            : null,
        removeLabel: "Remove staged import",
      }}
    />
  );
}
export { OnboardingImporterCrudPanelWorkspace };

export { ONBOARDING_IMPORTER_ENDPOINT, OnboardingImporterCrudPanel };
export type { OnboardingImporterCrudPanelProps };
