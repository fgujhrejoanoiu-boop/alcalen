// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SdkV1CrudPanelWorkspace } from "./SdkV1CrudPanel";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it("submits a team-scoped sdk-v1 request and renders the saved result", async () => {
  const calls: RequestInit[] = [];
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe("/api/v2/alcalen/sdk-v1");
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
    sdkLanguage: "typescript",
    protocol: "dual",
    schemaSpecId: "scheduling",
    schemaRevision: "v1.0.0",
    apiKeyScopes: ["bookings:read", "bookings:write"],
    breakingChangesCount: 0,
    gatewayOverheadMs: 7.2,
  };
  const result = {
    schemaSpecId: "scheduling",
    schemaRevision: "v1.0.0",
    sdkLanguage: "typescript",
    compatibilityStatus: "FROZEN_COMPATIBLE",
    apiKeyScopes: ["bookings:read", "bookings:write"],
  };
  const outcome =
    "scheduling \u00b7 v1.0.0 \u00b7 typescript \u00b7 FROZEN_COMPATIBLE \u00b7 bookings:read, bookings:write";
  render(<SdkV1CrudPanelWorkspace teamId={81} teams={[{ id: 81, name: "Studio" }]} />);
  await screen.findByText("No records yet for this team.");
  type("Specification ID", "scheduling");
  type("Schema revision", "v1.0.0");
  type("API scopes", "bookings:read, bookings:write");
  type("Detected breaking changes", "0");
  type("Gateway overhead in ms", "7.2");
  fireEvent.click(screen.getByRole("button", { name: "Register manifest" }));
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(new Headers(calls[0].headers).get("idempotency-key")).toBe("workspace-order");
  expect(JSON.parse(String(calls[0].body))).toMatchObject(expected);
  expect(await screen.findByText(outcome)).toBeTruthy();
});
