import { expect } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import * as primary from "../../apps/web/app/api/v2/alcalen/multi-timezone-travel-geo-override/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/travel-timezone-override/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F61",
  ["multi-timezone-travel-geo-override", primary],
  ["travel-timezone-override", alias],
  {
    hostUserId: "host-tokyo-01",
    homeTimezone: "America/New_York",
    travelTimezone: "Asia/Tokyo",
    tripStartIso: "2027-03-01T09:00:00.000Z",
    tripEndIso: "2027-03-05T17:00:00.000Z",
    geoCountryCode: "JP",
    autoRevertEnabled: true,
  },
  {
    invalid: [
      [{ tripEndIso: "2027-02-28T00:00:00Z" }, 400],
      [{ homeTimezone: "Mars/Orbit" }, 400],
      [{ workingHoursStart: "25:15" }, 400],
      [{ workingHoursEnd: "01:75" }, 400],
    ],
  },
  {
    "recomputes proposed hours on zone edits and discards projections on reversal": async ({
      create,
      patch,
    }) => {
      const row = await create({ availabilityInstants: ["2027-03-02T00:00:00Z"] });
      expect(JSON.parse(row.payloadJson).workingTimeProjection[0]).toMatchObject({
        localTime: "09:00",
        inWorkingHours: true,
      });
      const changed = await patch(row, { travelTimezone: "Europe/Berlin" });
      expect(JSON.parse(changed.payloadJson).workingTimeProjection[0]).toMatchObject({
        localTime: "01:00",
        inWorkingHours: false,
      });
      const reverted = await patch(changed, { status: "REVERTED" });
      expect(JSON.parse(reverted.payloadJson).workingTimeProjection).toEqual([]);
    },
    "accepts adjacent trips while serializing same-host overlap across keys": async ({
      tenantId,
      secret,
      patch,
    }) => {
      const authorization =
        "Bearer " + issueAlcalenBearerToken({ sub: "test-operator", tenantId, roles: ["admin"] }, secret);
      const post = (key: string, start = 1, end = 4, host = "host-1") =>
        alias.POST(
          new Request("https://calendar.example.invalid/api/v2/alcalen/travel-timezone-override", {
            method: "POST",
            headers: { authorization, "idempotency-key": key, "content-type": "application/json" },
            body: JSON.stringify({
              hostUserId: host,
              homeTimezone: "Europe/Berlin",
              travelTimezone: "Asia/Tokyo",
              tripStartIso: "2028-03-0" + start + "T10:00:00Z",
              tripEndIso: "2028-03-0" + end + "T10:00:00Z",
              geoCountryCode: "JP",
            }),
          })
        );
      const keys = ["receipt-first", "receipt-second"];
      const results = await Promise.all(keys.map((key) => post(key)));
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      const winner = results.findIndex((r) => r.status === 201);
      const saved = (await results[winner].json()).data;
      expect((await post(keys[winner])).status).toBe(200);
      expect((await post("adjacent", 4, 6)).status).toBe(201);
      expect((await post("overlap", 2, 5)).status).toBe(409);
      expect((await post("other-host", 1, 4, "host-2")).status).toBe(201);
      const edited = await patch(saved, { travelTimezone: "Asia/Seoul" });
      expect(JSON.parse(edited.payloadJson).scheduleSignature).not.toBe(
        JSON.parse(saved.payloadJson).scheduleSignature
      );
      const closed = await patch(edited, { status: "REVERTED" });
      await patch(closed, { status: "ACTIVE" }, 409);
      expect((await post("replacement")).status).toBe(201);
    },
  }
);
