import { randomUUID } from "node:crypto";
import { prisma } from "@calcom/prisma";
import { expect, it } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/offline-first-responsive-pwa-push-alerts/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/offline-pwa/route";
import { scope } from "./team-query";

it("orders device batches across retries, two tabs and local record removal", async () => {
  const route = (req: Request) => {
    const method = req.headers.get("x-test-method");
    if (method === "patch") return alias.PATCH(new Request(req, { method: "PATCH" }));
    if (method === "delete")
      return alias.DELETE(
        new Request(req.url + "?id=" + req.headers.get("x-test-id") + "&expectedVersion=1", {
          method: "DELETE",
          headers: req.headers,
        })
      );
    return req.headers.get("idempotency-key")?.startsWith("alias") ? alias.POST(req) : primary.POST(req);
  };
  const { send, tenantId } = await scope("offline-pwa", route);
  const write = (seq: number, opId: string, key: string = randomUUID(), deviceId = "phone") =>
    send(
      {
        deviceId,
        storageEngine: "opfs",
        lastSyncedSeq: seq,
        pendingMutations: [{ opId, seq: seq + 1, entityId: "private-note", action: "upsert" }],
      },
      { "idempotency-key": key }
    );
  expect((await write(4, "forged")).status).toBe(409);
  const keys = [randomUUID(), "alias" + randomUUID()];
  const responses = await Promise.all(keys.map((k) => write(0, "first", k)));
  expect(responses.map((r) => r.status).sort()).toEqual([201, 409]);
  const winner = responses.findIndex((r) => r.status === 201);
  const { data } = await responses[winner].json();
  expect(JSON.parse(data.payloadJson)).toMatchObject({ receivedThrough: 1, deliveryState: "RECEIVED" });
  expect((await write(0, "first", keys[winner])).status).toBe(200);
  expect((await write(1, "first")).status).toBe(409);
  expect((await write(0, "first", randomUUID(), "tablet")).status).toBe(201);
  expect((await write(1, "second")).status).toBe(201);
  expect((await write(1, "stale")).status).toBe(409);
  expect((await write(3, "gap")).status).toBe(409);
  const where = { tenantId };
  expect(await prisma.alcalenMobileSyncCursorF34.count({ where })).toBe(3);
  expect(
    (await send({ id: data.id, expectedVersion: 1, status: "SYNCED" }, { "x-test-method": "patch" })).status
  ).toBe(409);
  expect((await send({}, { "x-test-method": "delete", "x-test-id": data.id })).status).toBe(200);
  expect((await write(0, "reset")).status).toBe(409);
  expect(await prisma.alcalenUsageLedger.count({ where })).toBe(4);
  expect(
    await prisma.alcalenCreateReceipt.count({ where: { tenantId, featureKey: { startsWith: "f34:" } } })
  ).toBe(6);
});
