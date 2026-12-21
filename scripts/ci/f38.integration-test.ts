import { expect } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import * as primary from "../../apps/web/app/api/v2/alcalen/standalone-web-application/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/web-shell-session/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F38",
  ["standalone-web-application", primary],
  ["web-shell-session", alias],
  {
    userId: "test-operator",
    activeRoute: "/routing-forms",
    themeTokenSet: "dark",
    commandPaletteEnabled: true,
    standaloneModeVerified: true,
    lcpMs: 740,
    clsScore: 0.01,
    inpMs: 48,
    wcagCriticalViolations: 0,
  },
  {
    invalid: [
      [{ userId: "foreign" }, 403],
      [{ activeRoute: "//foreign.invalid" }, 400],
    ],
  },
  {
    "prevents a peer administrator from inspecting or changing a personal session": async ({
      create,
      patch,
      read,
      tenantId,
      secret,
    }) => {
      const row = await create();
      const authorization =
        "Bearer " + issueAlcalenBearerToken({ sub: "peer-operator", tenantId, roles: ["admin"] }, secret);
      const request = (method: string, query = "", body?: unknown) =>
        new Request("https://calendar.example.invalid/api/v2/alcalen/web-shell-session" + query, {
          method,
          headers: { authorization, "content-type": "application/json" },
          body: body ? JSON.stringify(body) : undefined,
        });
      const query = "?id=" + row.id;
      const [own, foreign, list] = await Promise.all([
        read(row.id),
        alias.GET(request("GET", query)),
        alias.GET(request("GET")),
      ]);
      expect(own.id).toBe(row.id);
      expect(foreign.status).toBe(404);
      expect(list.status).toBe(200);
      expect(await list.text()).not.toContain(row.id);
      expect(
        (await alias.PATCH(request("PATCH", "", { id: row.id, expectedVersion: 1, lcpMs: 1200 }))).status
      ).toBe(404);
      expect((await alias.DELETE(request("DELETE", query))).status).toBe(404);
      const next = await patch(row, { lcpMs: 1200 });
      expect(JSON.parse(next.payloadJson)).toMatchObject({ vitalsCompliant: false, slaCompliant: false });
    },
  }
);
