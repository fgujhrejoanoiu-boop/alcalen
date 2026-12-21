// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PaymentGatedConsultationPanelWorkspace } from "./PaymentGatedConsultationPanel";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it("submits a team-scoped payment-gated request and renders the saved result", async () => {
  const calls: RequestInit[] = [];
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe("/api/v2/alcalen/payment-gated");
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
  const result = { bookingUid: "bk42", currency: "USD", noShowFeeCents: 550 },
    outcome = "bk42 · USD 5.50 no-show fee",
    expected = {
      bookingUid: "bk42",
      stripePaymentIntentId: "pi_consult42",
      amountCents: 2200,
      currency: "USD",
      noShowFeePercent: 25,
    };
  render(<PaymentGatedConsultationPanelWorkspace teamId={81} teams={[{ id: 81, name: "Studio" }]} />);
  await screen.findByText("No records yet for this team.");
  type("Booking UID", "bk42");
  type("Stripe payment intent ID", "pi_consult42");
  type("Amount in minor units", "2200");
  type("No-show fee percentage", "25");
  fireEvent.click(screen.getByRole("button", { name: "Verify quote" }));
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(new Headers(calls[0].headers).get("idempotency-key")).toBe("workspace-order");
  expect(JSON.parse(String(calls[0].body))).toMatchObject(expected);
  expect(await screen.findByText(outcome)).toBeTruthy();
});
