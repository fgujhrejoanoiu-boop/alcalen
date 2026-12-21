import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { initialAlcalenStatus } from "../../../api/v2/src/modules/alcalen/alcalen-feature-status";
import { buildAuthHeaders, fetchCrudList } from "./AlcalenBatch2CrudClient";
import { createBatch16CrudClient } from "./AlcalenBatch16CrudClient";
import { AlcalenPanelChrome } from "./AlcalenPanelChrome";
import { buildHeaders, CrudTransport, initialCrudState, reduceCrudState } from "./alcalen-crud";
import {
  buildAlcalenDomainCreatePayload,
  buildAlcalenDomainUpdatePayload,
  decodeAlcalenPrismaPayloadJson,
  FEATURE_ADAPTERS,
  resolveValidUpdateStatus,
} from "./alcalen-ui-domain-adapter";

const input = { name: "A", status: "ACTIVE", config: { label: "supplied" } };

describe("Shared Alcalen web contract", () => {
  it("starts every state in an editable phase without claiming approval, rendering or payment", () => {
    for (const key of Object.keys(FEATURE_ADAPTERS)) {
      for (const degraded of [true, false]) {
        const status = initialAlcalenStatus(`R18-F${key.slice(1)}`, degraded);
        expect(resolveValidUpdateStatus(key, status)).toBe(status);
      }
    }
    expect(initialAlcalenStatus("R18-F12", false)).toBe("PENDING_APPROVAL");
    expect(initialAlcalenStatus("R18-F24", true)).toBe("QUEUED");
    expect(initialAlcalenStatus("R18-F48", false)).toBe("REAUTH_PENDING");
    expect(initialAlcalenStatus("R18-F21", true)).toBe("DEGRADED");
    expect(initialAlcalenStatus("R18-F01", true)).toBe("DEGRADED_FALLBACK");
    expect(() => initialAlcalenStatus("unknown", false)).toThrow();
  });

  it("sends only supplied inputs for every feature and never maps pause to a destructive state", () => {
    expect(Object.keys(FEATURE_ADAPTERS)).toHaveLength(80);
    for (const [key, adapter] of Object.entries(FEATURE_ADAPTERS)) {
      expect(buildAlcalenDomainCreatePayload(key, input)).toEqual({
        name: "A",
        status: "ACTIVE",
        label: "supplied",
      });
      expect(resolveValidUpdateStatus(key, adapter.allowedUpdateStatuses[0])).toBe(
        adapter.allowedUpdateStatuses[0]
      );
    }
    expect(() => resolveValidUpdateStatus("f09", "paused")).toThrow();
    expect(() => buildAlcalenDomainCreatePayload("unknown", input)).toThrow();
  });
  it("prevents config from overriding version and ID and requires the saved version", () => {
    const edit = { ...input, id: "actual", config: { id: "different", expectedVersion: 99 } };
    expect(() => buildAlcalenDomainUpdatePayload("f43", edit)).toThrow();
    expect(buildAlcalenDomainUpdatePayload("f43", edit, 2)).toMatchObject({
      id: "actual",
      expectedVersion: 2,
    });
    expect(() => decodeAlcalenPrismaPayloadJson({ payloadJson: "{" })).toThrow();
    expect(() => decodeAlcalenPrismaPayloadJson({ payloadJson: "[]" })).toThrow();
  });
  it("rejects malformed success responses and never synthesizes rows", async () => {
    const transport = new CrudTransport({ mode: "session" }, async () => Response.json({}));
    await expect(transport.list("/api")).rejects.toThrow();
    await expect(transport.save("/api", "POST", input)).rejects.toThrow();
    await expect(transport.remove("/api", "row")).rejects.toThrow();
  });
  it("preserves auth mode and never forwards credentials to arbitrary paths", async () => {
    expect(buildAuthHeaders("cal_example")).toHaveProperty("X-Api-Key", "cal_example");
    expect(buildAuthHeaders("cal_example")).not.toHaveProperty("Authorization");
    expect(buildHeaders({ mode: "bearer", credential: "signed", tenantId: "team-45" })).toMatchObject({
      Authorization: "Bearer signed",
      "X-Tenant-Id": "team-45",
    });
    expect(() => buildHeaders({ mode: "apiKey" })).toThrow();
    await expect(fetchCrudList("https://other.invalid", "cal_example")).rejects.toThrow();
  });
  it("submits batch 16 edits at the collection and encodes the delete key", async () => {
    const id = "a&b",
      slug = "autonomous-nl-execution";
    const client = createBatch16CrudClient({ mode: "session" }, async (path, init) => {
      const url = new URL(String(path), "https://example.test");
      expect(url.pathname).toBe("/api/v2/alcalen/" + slug);
      if (init?.method === "DELETE") {
        expect(url.searchParams.get("id")).toBe(id);
        expect(url.searchParams.get("expectedVersion")).toBe("3");
        return Response.json({ id, deleted: true });
      }
      expect(JSON.parse(String(init?.body))).toMatchObject({ id, expectedVersion: 2 });
      return Response.json({ data: { id, status: "ACTIVE", version: 3, payloadJson: '{"name":"Saved"}' } });
    });
    expect((await client.update(slug, id, { status: "ACTIVE" }, { expectedVersion: 2 })).item.name).toBe(
      "Saved"
    );
    await client.remove(slug, id, { expectedVersion: 3 });
  });
  it("reports loading, degraded and error states with a disabled refresh during a write", () => {
    const loading = reduceCrudState(initialCrudState, { type: "LOAD_START" });
    expect(loading.loading).toBe(true);
    const active = reduceCrudState(loading, {
      type: "LOAD_SUCCESS",
      items: [],
      degradedActive: true,
      degradedMessage: "Offline",
    });
    const failed = reduceCrudState(active, { type: "MUTATE_ERROR", message: "Conflict" });
    const html = renderToStaticMarkup(
      <AlcalenPanelChrome {...failed} title="Queue" onRefresh={() => {}} mutating />
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain('role="status"');
    expect(html).toContain('disabled=""');
    expect(html).toContain("Offline");
    expect(html).toContain("Conflict");
  });
});
