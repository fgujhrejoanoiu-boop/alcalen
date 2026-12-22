import { expect } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import * as primary from "../../apps/web/app/api/v2/alcalen/recurring-package-credits/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/recurring-series-package-credits/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F57",
  ["recurring-package-credits", primary],
  ["recurring-series-package-credits", alias],
  {
    packageId: "pkg_coaching_12",
    clientId: "cli_acme_01",
    totalCredits: 12,
    redeemedCredits: 2,
    requestedSessions: 4,
    rrule: "FREQ=WEEKLY;BYDAY=MO,WE;COUNT=4",
    ianaTimezone: "America/Los_Angeles",
    expiresAtIso: "2027-12-31T23:59:59Z",
    r20InvoiceRef: "r20_inv_9001",
    r26ContactId: "r26_contact_42",
  },
  {
    invalid: [
      [{ rrule: "FREQ=DAILY;COUNT=3" }, 400],
      [{ redeemedCredits: 13 }, 400],
      [{ ianaTimezone: "Unknown/Central" }, 400],
    ],
  },
  {
    "preserves local start times over spring forward before charging the series": async ({ create }) => {
      const row = await create({ firstSessionIso: "2027-03-08T17:00:00Z" });
      expect(JSON.parse(row.payloadJson)).toMatchObject({
        scheduleState: "EXPANDED",
        sessionStartTimes: [
          "2027-03-08T17:00:00.000Z",
          "2027-03-10T17:00:00.000Z",
          "2027-03-15T16:00:00.000Z",
          "2027-03-17T16:00:00.000Z",
        ],
      });
    },
    "serializes competing debits and never credits a soft deletion": async ({
      secret,
      tenantId,
      patch,
      send,
    }) => {
      const authorization =
        "Bearer " + issueAlcalenBearerToken({ sub: "test-operator", tenantId, roles: ["admin"] }, secret);
      const post = (key: string, redeemedCredits: number, totalCredits = 8) =>
        primary.POST(
          new Request("https://calendar.example.invalid/api/v2/alcalen/recurring-package-credits", {
            method: "POST",
            headers: { authorization, "content-type": "application/json", "idempotency-key": key },
            body: JSON.stringify({
              packageId: "pkg-series",
              clientId: "client",
              totalCredits,
              redeemedCredits,
              requestedSessions: 4,
              rrule: "FREQ=WEEKLY;COUNT=4",
              ianaTimezone: "UTC",
              r20InvoiceRef: "invoice",
              r26ContactId: "contact",
            }),
          })
        );
      const keys = ["first-claim", "second-claim"];
      const results = await Promise.all(keys.map((key) => post(key, 0)));
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      const index = results.findIndex((r) => r.status === 201);
      const saved = (await results[index].json()).data;
      expect((await post(keys[index], 0)).status).toBe(200);
      await patch(saved, { status: "REFUNDED" }, 400);
      await patch(saved, { redeemedCredits: 0 }, 400);
      expect(
        (
          await send(
            ["recurring-package-credits", primary],
            "DELETE",
            undefined,
            "?id=" + saved.id + "&expectedVersion=1"
          )
        ).status
      ).toBe(200);
      expect((await post("restart-debit", 0)).status).toBe(409);
      expect((await post("raise-limit", 4, 100)).status).toBe(409);
      const remaining = await post("finish-package", 4);
      expect(remaining.status).toBe(201);
      expect(JSON.parse((await remaining.json()).data.payloadJson).projectedRemainingCredits).toBe(0);
    },
  }
);
