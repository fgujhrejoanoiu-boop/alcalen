// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { BookingWorkspace, field, hostIds, InputField, type WorkspaceSpec } from "./BookingWorkspace";

const teams = [
  { id: 1, name: "First" },
  { id: 2, name: "Second" },
];
const record = {
  id: "entry/1",
  version: 4,
  status: "ACTIVE",
  payloadJson: JSON.stringify({ name: "First team's record" }),
};
const spec: WorkspaceSpec = {
  slug: "weighted",
  title: "Routing",
  description: "Preview",
  submit: "Submit",
  fields: <InputField label="Pool" name="pool" />,
  payload: (form) => ({ pool: field(form, "pool") }),
  summary: (data) => String(data.name),
  edit: () => ({ label: "Pause", changes: { status: "PAUSED" } }),
};
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const page = (teamId = 1) => <BookingWorkspace scope={{ teamId, teams }} spec={spec} />;
it("removes stale rows and requires a refresh after a competing edit", async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ data: [record] }))
    .mockResolvedValueOnce(Response.json({}, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ data: [] }));
  vi.stubGlobal("fetch", request);
  render(page());
  await screen.findByText("First team's record");
  click("Pause");
  expect((await screen.findByRole("alert")).textContent).toContain("Refresh");
  expect(screen.queryByText("First team's record")).toBeNull();
  expect(request.mock.calls[1][0]).toBe("/api/v2/alcalen/weighted");
  expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({
    id: record.id,
    status: "PAUSED",
    expectedVersion: 4,
  });
  click("Refresh");
  await screen.findByText("No records yet for this team.");
});
it("confirms removal and passes the exact version on the collection URL", async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ data: [record] }))
    .mockResolvedValueOnce(Response.json({ deleted: true, id: record.id }))
    .mockResolvedValueOnce(Response.json({ data: [] }));
  vi.stubGlobal("fetch", request);
  render(page());
  await screen.findByText("First team's record");
  click("Remove");
  expect(request).toHaveBeenCalledTimes(1);
  click("Confirm removal");
  await screen.findByText("No records yet for this team.");
  expect(request.mock.calls[1][0]).toBe("/api/v2/alcalen/weighted?id=entry%2F1&expectedVersion=4");
  expect(request.mock.calls[1][1].method).toBe("DELETE");
});
it("keeps the idempotency key across a transport failure and resets after success", async () => {
  const randomUUID = vi.fn().mockReturnValueOnce("original-key").mockReturnValueOnce("fresh-key");
  vi.stubGlobal("crypto", { randomUUID });
  const attempts: string[] = [];
  let refreshFinished: (() => void) | undefined;
  const refresh = new Promise<void>((resolve) => {
    refreshFinished = resolve;
  });
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    if (init.method === "GET") {
      if (attempts.length === 2) await refresh;
      return Response.json({ data: [] });
    }
    attempts.push(new Headers(init.headers).get("idempotency-key") ?? "");
    if (attempts.length === 1) throw Error("lost response");
    return Response.json({ data: record });
  });
  render(page());
  await screen.findByText("No records yet for this team.");
  const field = screen.getByLabelText("Pool");
  fireEvent.change(field, { target: { value: "Sales" } });
  click("Submit");
  await screen.findByRole("alert");
  click("Refresh");
  await screen.findByText("No records yet for this team.");
  click("Submit");
  await screen.findByText("Saved record entry/1");
  expect((field as HTMLInputElement).value).toBe("");
  expect(field.matches(":disabled")).toBe(true);
  click("Submit");
  expect(attempts).toEqual(["original-key", "original-key"]);
  if (!refreshFinished) throw Error("Missing refresh resolver");
  refreshFinished();
  await waitFor(() => expect(field.matches(":disabled")).toBe(false));
  fireEvent.change(field, { target: { value: "Other" } });
  click("Submit");
  await waitFor(() => expect(attempts).toEqual(["original-key", "original-key", "fresh-key"]));
  await waitFor(() => expect(field.matches(":disabled")).toBe(false));
  expect((field as HTMLInputElement).value).toBe("");
});
it("clears previous tenant state and locks the form on denial", async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ data: [record] }))
    .mockResolvedValueOnce(Response.json({}, { status: 403 }));
  vi.stubGlobal("fetch", request);
  const view = render(page());
  await screen.findByText("First team's record");
  expect(screen.getByRole("link", { name: "Second" }).getAttribute("href")).toBe("/alcalen/2/weighted");
  view.rerender(page(2));
  expect((await screen.findByRole("alert")).textContent).toContain("Access denied");
  expect(screen.queryByText("First team's record")).toBeNull();
  expect(screen.getByLabelText("Pool").matches(":disabled")).toBe(true);
  expect(new Headers(request.mock.calls[1][1].headers).get("x-tenant-id")).toBe("team-2");
});
it("disables writes during degraded service", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ data: [record], degraded: true }));
  render(page());
  await screen.findByText("First team's record");
  expect(screen.getByRole("button", { name: "Pause" }).matches(":disabled")).toBe(true);
  expect(screen.getByLabelText("Pool").matches(":disabled")).toBe(true);
});
it("rejects duplicate host IDs and malformed entries before a request", () => {
  const form = new FormData();
  for (const ids of ["5, 5", "5,,6", "2.3", "005", "1e3", "2147483648"]) {
    form.set("hosts", ids);
    expect(() => hostIds(form)).toThrow();
  }
  form.set("hosts", "4, 8");
  expect(hostIds(form, 2)).toEqual(["4", "8"]);
});
