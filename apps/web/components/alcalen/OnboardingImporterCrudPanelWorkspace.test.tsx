// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { OnboardingImporterCrudPanelWorkspace } from "./OnboardingImporterCrudPanel";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it("submits a team-scoped onboarding-importer request and renders the saved result", async () => {
  const calls: RequestInit[] = [];
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe("/api/v2/alcalen/onboarding-importer");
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
    workspaceSlug: "office-hours",
    timezone: "Europe/London",
    sourceProvider: "calendly",
    stage: "IMPORT",
    completedSteps: ["select_template"],
    importedTemplates: [{ externalId: "consult-18", title: "Welcome visit", durationMinutes: 30 }],
  };
  const result = {
    workspaceSlug: "office-hours",
    timezone: "Europe/London",
    stage: "IMPORT",
    importedTemplateCount: 1,
    normalizedTemplates: [],
  };
  const outcome = "office-hours \u00b7 Europe/London \u00b7 IMPORT \u00b7 1 staged";
  render(<OnboardingImporterCrudPanelWorkspace teamId={81} teams={[{ id: 81, name: "Studio" }]} />);
  await screen.findByText("No records yet for this team.");
  type("Workspace slug", "office-hours");
  type("Time zone", "Europe/London");
  type("Original template ID", "consult-18");
  type("Template title", "Welcome visit");
  type("Duration in minutes", "30");
  type("Observed page load (LCP in ms)", "640");
  fireEvent.click(screen.getByRole("button", { name: "Stage template" }));
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(new Headers(calls[0].headers).get("idempotency-key")).toBe("workspace-order");
  expect(JSON.parse(String(calls[0].body))).toMatchObject(expected);
  expect(await screen.findByText(outcome)).toBeTruthy();
});
