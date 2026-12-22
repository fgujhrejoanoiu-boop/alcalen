// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { R22RebacCrudPanelWorkspace } from "./R22RebacCrudPanel";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it("submits a team-scoped rebac request and renders the saved result", async () => {
  const calls: RequestInit[] = [];
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe("/api/v2/alcalen/rebac");
    expect(new Headers(init.headers).get("x-tenant-id")).toBe("team-81");
    const record = { id: "entry-1", status: "ACTIVE", version: 1, payloadJson: JSON.stringify(result) };
    if (init.method === "POST") {
      calls.push(init);
      return Response.json({ data: record }, { status: 201 });
    }
    return Response.json({ data: calls.length ? [record] : [] });
  });
  vi.stubGlobal("fetch", fetcher);
  vi.stubGlobal("crypto", { randomUUID: () => "workspace-order" });
  const type = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  const expected = {
    subjectType: "user",
    subjectId: "me",
    relation: "viewer",
    objectType: "team",
    objectId: "team-81",
  };
  const result = { tupleString: "#viewer@user:user-" };
  const outcome = "#viewer@user:user-";
  render(<R22RebacCrudPanelWorkspace teamId={81} teams={[{ id: 81, name: "Studio" }]} />);
  await screen.findByText("No records yet for this team.");
  type("Member ID or me", "me");
  fireEvent.click(screen.getByRole("button", { name: "Record permission" }));
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(new Headers(calls[0].headers).get("idempotency-key")).toBe("workspace-order");
  expect(JSON.parse(String(calls[0].body))).toMatchObject(expected);
  expect(await screen.findByText(outcome)).toBeTruthy();
});
