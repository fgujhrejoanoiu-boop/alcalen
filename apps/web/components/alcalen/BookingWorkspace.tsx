"use client";
import { type FormEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CrudError, type CrudRecord, CrudTransport } from "./alcalen-crud";

interface TeamScope {
  teamId: number;
  teams: readonly { id: number; name: string }[];
}
type Changes = Record<string, unknown>;
interface WorkspaceSpec {
  slug: string;
  title: string;
  description: string;
  submit: string;
  fields: ReactNode;
  payload: (form: FormData) => Changes;
  summary: (data: Changes) => ReactNode;
  edit?: (item: CrudRecord) => { label: string; changes: Changes } | null;
  removeLabel?: string;
}
function field(form: FormData, key: string) {
  const value = form.get(key);
  if (typeof value !== "string" || !value.trim()) throw Error("Complete all required fields.");
  return value.trim();
}
function optionalBooking(form: FormData) {
  const value = form.get("bookingUid");
  return typeof value === "string" && value.trim() ? { bookingUid: value.trim() } : {};
}
function hostIds(form: FormData, min = 1) {
  const ids = field(form, "hosts")
    .split(",")
    .map((value) => value.trim());
  if (
    ids.length < min ||
    ids.length > 50 ||
    new Set(ids).size !== ids.length ||
    ids.some((id) => !/^[1-9]\d{0,9}$/.test(id) || Number(id) > 2147483647)
  )
    throw Error("Enter " + min + " to 50 distinct host IDs, separated by commas.");
  return ids;
}
function message(error: unknown) {
  if (!(error instanceof CrudError))
    return "The request could not be verified. Check your connection and try again.";
  switch (error.status) {
    case 401:
      return "Your session expired. Sign in again.";
    case 403:
      return "Access denied. Check the selected team and your permissions.";
    case 409:
      return "This request conflicts with current data. Refresh before retrying.";
    case 429:
      return "Too many requests. Wait a moment before retrying.";
    case 400:
    case 422:
      return error.message;
    default:
      return "The service is unavailable. Retry the same request when it recovers.";
  }
}
function useRecords(teamId: number, slug: string) {
  const endpoint = "/api/v2/alcalen/" + slug;
  const client = useMemo(() => new CrudTransport({ mode: "session", tenantId: "team-" + teamId }), [teamId]);
  const [rows, setRows] = useState<CrudRecord[]>([]);
  const [warning, setWarning] = useState("");
  const [busy, setBusy] = useState(true);
  const [degraded, setDegraded] = useState(false);
  const [blocked, setBlocked] = useState(true);
  const [notice, setNotice] = useState("");
  const generation = useRef(0);
  const active = useRef(false);
  const attempt = useRef<{ request: string; key: string } | null>(null);
  const run = useCallback(
    async (operation?: () => Promise<string>) => {
      if (active.current) return;
      active.current = true;
      const id = ++generation.current;
      setBusy(true);
      setWarning("");
      setNotice("");
      try {
        if (operation) {
          const result = await operation();
          if (id !== generation.current) return;
          setNotice(result);
        }
        const page = await client.list(endpoint);
        if (id !== generation.current) return;
        setRows(page.items);
        setDegraded(page.degradedActive);
        setBlocked(false);
      } catch (error) {
        if (id !== generation.current) return;
        setWarning(message(error));
        const refresh =
          !operation || !(error instanceof CrudError) || [401, 403, 404, 409].includes(error.status);
        if (refresh) {
          setBlocked(true);
          setRows([]);
        }
      } finally {
        if (id === generation.current) {
          active.current = false;
          setBusy(false);
        }
      }
    },
    [client, endpoint]
  );
  useEffect(() => {
    void run();
    return () => {
      generation.current++;
      active.current = false;
      attempt.current = null;
    };
  }, [run]);
  function save(input: Changes, form: HTMLFormElement) {
    return run(async () => {
      const request = JSON.stringify(input);
      if (attempt.current?.request !== request) attempt.current = { request, key: crypto.randomUUID() };
      const saved = await client.save(endpoint, "POST", input, { idempotencyKey: attempt.current.key });
      attempt.current = null;
      form.reset();
      return "Saved record " + saved.id;
    });
  }
  function edit(item: CrudRecord, changes: Changes) {
    return run(async () => {
      await client.save(endpoint, "PATCH", { ...changes, id: item.id, expectedVersion: item.version });
      return "Updated record " + item.id;
    });
  }
  function remove(item: CrudRecord) {
    return run(async () => {
      await client.remove(endpoint, item.id, { expectedVersion: item.version });
      return "Removed record " + item.id;
    });
  }
  return { rows, warning, busy, notice, blocked, degraded, save, edit, remove, refresh: () => run() };
}
type Records = ReturnType<typeof useRecords>;
function WorkspaceRecord({ item, spec, source }: { item: CrudRecord; spec: WorkspaceSpec; source: Records }) {
  const [confirming, setConfirming] = useState(false);
  const action = spec.edit?.(item);
  const disabled = source.busy || source.blocked || source.degraded;
  return (
    <li className="rounded-lg border border-subtle p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 break-words">
          <p className="font-medium text-emphasis">{spec.summary(item.config)}</p>
          <p className="mt-1 break-all text-subtle text-xs">
            {item.status} · v{item.version} · {item.id}
          </p>
        </div>
        <div className="flex flex-wrap gap-3 text-sm">
          {confirming ? (
            <>
              <button
                type="button"
                disabled={disabled}
                onClick={() => {
                  setConfirming(false);
                  void source.remove(item);
                }}>
                Confirm removal
              </button>
              <button type="button" onClick={() => setConfirming(false)}>
                Keep record
              </button>
            </>
          ) : (
            <>
              {action && (
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => void source.edit(item, action.changes)}>
                  {action.label}
                </button>
              )}
              <button type="button" disabled={disabled} onClick={() => setConfirming(true)}>
                {spec.removeLabel ?? "Remove"}
              </button>
            </>
          )}
        </div>
      </div>
    </li>
  );
}
function TeamWorkspace({ scope, spec }: { scope: TeamScope; spec: WorkspaceSpec }) {
  const source = useRecords(scope.teamId, spec.slug);
  const [validation, setValidation] = useState("");
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (source.busy || source.blocked || source.degraded) return;
    const form = event.currentTarget;
    setValidation("");
    try {
      void source.save(spec.payload(new FormData(form)), form);
    } catch (error) {
      setValidation(error instanceof Error ? error.message : "Review the required fields.");
    }
  }
  return (
    <main className="mx-auto max-w-4xl space-y-8 px-5 py-10 text-default">
      <header className="space-y-3">
        <nav aria-label="Your teams" className="flex flex-wrap gap-4 text-sm">
          {scope.teams.map((team) => (
            <a
              key={team.id}
              aria-current={scope.teamId === team.id ? "page" : undefined}
              className={scope.teamId === team.id ? "font-semibold underline" : ""}
              href={`/alcalen/${team.id}/${spec.slug}`}>
              {team.name}
            </a>
          ))}
        </nav>
        <h1 className="font-semibold text-2xl text-emphasis">{spec.title}</h1>
        <p className="text-sm text-subtle">{spec.description}</p>
      </header>
      {source.warning && <p role="alert">{source.warning}</p>}
      {source.degraded && <p role="status">The provider is degraded. Editing is temporarily disabled.</p>}
      {source.notice && <p role="status">{source.notice}</p>}
      <form onSubmit={submit}>
        <fieldset
          disabled={source.busy || source.blocked || source.degraded}
          className="grid gap-5 rounded-xl border border-subtle p-5 sm:grid-cols-2">
          {spec.fields}
          {validation && (
            <p role="alert" className="sm:col-span-2">
              {validation}
            </p>
          )}
          <div className="sm:col-span-2">
            <button
              type="submit"
              className="rounded-md bg-inverted px-4 py-2 font-medium text-inverted text-sm disabled:opacity-50">
              {spec.submit}
            </button>
          </div>
        </fieldset>
      </form>
      <section aria-label="Team records" aria-busy={source.busy} className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="font-semibold text-emphasis">Team records</h2>
          <button
            type="button"
            className="text-sm underline"
            disabled={source.busy}
            onClick={() => void source.refresh()}>
            Refresh
          </button>
        </div>
        {source.busy && <p role="status">Updating records…</p>}
        {!source.busy && !source.blocked && !source.rows.length && (
          <p className="text-subtle">No records yet for this team.</p>
        )}
        <ul className="space-y-3">
          {source.rows.map((row) => (
            <WorkspaceRecord key={row.id + "-" + row.version} item={row} source={source} spec={spec} />
          ))}
        </ul>
      </section>
    </main>
  );
}
function BookingWorkspace({ scope, spec }: { scope: TeamScope; spec: WorkspaceSpec }) {
  return <TeamWorkspace key={scope.teamId + "-" + spec.slug} scope={scope} spec={spec} />;
}
function InputField({ label, ...props }: React.InputHTMLAttributes<HTMLInputElement> & { label: string }) {
  return (
    <label className="grid gap-2 font-medium text-sm">
      {label}
      <input
        required
        className="rounded-md border border-default bg-default px-3 py-2 font-normal"
        {...props}
      />
    </label>
  );
}
export { BookingWorkspace, InputField, field, hostIds, optionalBooking };
export type { WorkspaceSpec, TeamScope };
