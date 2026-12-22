// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { BillingMeteringCrudPanelWorkspace } from "./BillingMeteringCrudPanel";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it("submits a team-scoped billing-metering request and renders the saved result", async () => {
  const calls: RequestInit[] = [];
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe("/api/v2/alcalen/billing-metering");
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
    source: "preview",
    planTier: "PRO",
    billingWindow: "2026-12",
    meterName: "bookings_confirmed",
    includedUnits: 1000,
    consumedUnits: 1250,
    overageUnitPriceCents: 4,
  };
  const result = {
    source: "preview",
    billingWindow: "2026-12",
    meterName: "bookings_confirmed",
    consumedUnits: 1250,
    overageCents: 1000,
  };
  const outcome =
    "Preview \u00b7 2026-12 \u00b7 bookings_confirmed \u00b7 1250 units \u00b7 1000 cents over allowance";
  render(<BillingMeteringCrudPanelWorkspace teamId={81} teams={[{ id: 81, name: "Studio" }]} />);
  await screen.findByText("No records yet for this team.");
  type("UTC month (YYYY-MM)", "2026-12");
  type("Meter name", "bookings_confirmed");
  type("Included units", "1000");
  type("Used units", "1250");
  type("Price per extra unit in cents", "4");
  fireEvent.click(screen.getByRole("button", { name: "Save reading" }));
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(new Headers(calls[0].headers).get("idempotency-key")).toBe("workspace-order");
  expect(JSON.parse(String(calls[0].body))).toMatchObject(expected);
  expect(await screen.findByText(outcome)).toBeTruthy();
});

it("takes a ledger reading without sending the simulator's pricing or usage", async () => {
  const writes: string[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    if (init.method === "POST") {
      writes.push(String(init.body));
      return Response.json(
        { data: { id: "reading", status: "ACTIVE", version: 1, payloadJson: "{}" } },
        { status: 201 }
      );
    }
    return Response.json({ data: [] });
  });
  vi.stubGlobal("crypto", { randomUUID: () => "ledger-read" });
  render(<BillingMeteringCrudPanelWorkspace teamId={81} teams={[{ id: 81, name: "Studio" }]} />);
  await screen.findByText("No records yet for this team.");
  fireEvent.change(screen.getByLabelText("UTC month (YYYY-MM)"), { target: { value: "2026-09" } });
  fireEvent.change(screen.getByLabelText("Meter name"), { target: { value: "routes" } });
  fireEvent.change(screen.getByLabelText("Used units"), { target: { value: "77" } });
  fireEvent.click(screen.getByLabelText("Use subscription and ledger"));
  expect(screen.queryByLabelText("Used units")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Save reading" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(JSON.parse(writes[0])).toEqual({ source: "ledger", meterName: "routes", billingWindow: "2026-09" });
  await screen.findByText("Saved record reading");
});
