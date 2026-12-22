import type { PrismaTransaction } from "@calcom/prisma";
import { z } from "zod";
import { runtimeEnv } from "../../apps/api/v2/src/modules/alcalen/alcalen-env";
import { resolveDefaultAlcalenPrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-bootstrap";
import {
  computeAuditChecksum,
  verifyHmacSignature,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import { PrismaAlcalenStateRepository } from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const bridge = z.enum(["n8n", "temporal", "inngest", "webhook"]);
const identifier = z.string().regex(/^[A-Za-z0-9_.:-]{1,160}$/);
const receipt = z
  .object({
    tenantId: identifier,
    bridge,
    deliveryId: identifier,
    id: identifier,
    eventId: identifier,
    eventSignature: z.string().regex(/^[0-9a-f]{64}$/),
    attempt: z.number().int().min(1).max(20),
    expectedVersion: z.number().int().positive().max(2147483647),
  })
  .strict();
const keys = z.array(z.object({ tenantId: identifier, bridge, key: z.string().min(32) }).strict());
type Receipt = z.infer<typeof receipt>;
class Rejected extends Error {
  constructor(readonly status: number) {
    super("Receipt rejected");
  }
}
async function boundedBody(request: Request) {
  const stream = request.body?.getReader();
  if (!stream) throw new Rejected(400);
  const bytes = new Uint8Array(4096);
  let offset = 0;
  for (;;) {
    const chunk = await stream.read();
    if (chunk.done) break;
    if (offset + chunk.value.length > bytes.length) {
      await stream.cancel();
      throw new Rejected(413);
    }
    bytes.set(chunk.value, offset);
    offset += chunk.value.length;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, offset));
  } catch {
    throw new Rejected(400);
  }
}
async function authenticate(request: Request): Promise<Receipt> {
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json")
    throw new Rejected(415);
  const timestamp = request.headers.get("x-alcalen-timestamp") ?? "";
  const signature = request.headers.get("x-alcalen-signature") ?? "";
  if (
    !/^\d{10}$/.test(timestamp) ||
    Math.abs(Date.now() - Number(timestamp) * 1000) > 300000 ||
    !/^[a-f0-9]{64}$/.test(signature)
  )
    throw new Rejected(401);
  const raw = await boundedBody(request);
  let input: Receipt;
  try {
    input = receipt.parse(JSON.parse(raw));
  } catch {
    throw new Rejected(400);
  }
  const configured = keys.parse(JSON.parse(runtimeEnv.ALCALEN_R03_ACK_KEYS ?? "[]"));
  const match = configured.filter((k) => k.tenantId === input.tenantId && k.bridge === input.bridge);
  if (match.length !== 1) throw new Rejected(401);
  const secret = match[0].key;
  if (secret === runtimeEnv.ALCALEN_SIGNING_SECRET || configured.filter((k) => k.key === secret).length !== 1)
    throw new Rejected(503);
  if (!verifyHmacSignature("r03-ack-v1." + timestamp + "." + raw, signature, secret)) throw new Rejected(401);
  return input;
}
async function applyReceipt(tx: PrismaTransaction, input: Receipt) {
  const { tenantId, deliveryId, id, expectedVersion } = input;
  const key = { tenantId, featureKey: "r03-ack:" + input.bridge, idempotencyKey: deliveryId };
  const requestHash = computeAuditChecksum(input);
  const inserted = await tx.alcalenCreateReceipt.createMany({
    data: [{ ...key, requestHash }],
    skipDuplicates: true,
  });
  if (!inserted.count) {
    const previous = await tx.alcalenCreateReceipt.findUniqueOrThrow({
      where: { tenantId_featureKey_idempotencyKey: key },
    });
    if (previous.requestHash !== requestHash) throw new Rejected(409);
    return { deduplicated: true };
  }
  const repository = new PrismaAlcalenStateRepository(
    "R18-F13",
    tx.alcalenCloudeventsOutboxF13,
    tx.alcalenUsageLedger
  );
  const row = await repository.findActiveById(tenantId, id);
  if (!row) throw new Rejected(404);
  const data = JSON.parse(row.payloadJson);
  if (
    row.version !== expectedVersion ||
    data.targetBridge !== input.bridge ||
    data.cloudEvent.id !== input.eventId ||
    data.cloudEvent.signature !== input.eventSignature ||
    data.cloudEvent.tenantid !== tenantId ||
    data.pollingBatch.attempt !== input.attempt ||
    data.outboxState !== "ENQUEUED" ||
    row.status === "DEGRADED_FALLBACK" ||
    data.degradedFallback
  )
    throw new Rejected(409);
  const state = "DISPATCHED";
  const updated = await repository.updateWithOptimisticLock({
    tenantId,
    id,
    expectedVersion,
    status: state,
    payload: {
      outboxState: state,
      pollingBatch: { ...data.pollingBatch, state, nextRetryDelayMs: 0 },
      deliveryId,
      acknowledgedAt: new Date().toISOString(),
    },
  });
  if (!updated.updated) throw new Rejected(409);
  return { deduplicated: false };
}
async function acknowledge(request: Request) {
  const headers = { "cache-control": "no-store" };
  try {
    const input = await authenticate(request);
    const result = await resolveDefaultAlcalenPrismaClient().$transaction((tx) => applyReceipt(tx, input));
    return Response.json(result, { headers });
  } catch (error) {
    const status = error instanceof Rejected ? error.status : 503;
    return Response.json({ error: "Delivery acknowledgement unavailable" }, { status, headers });
  }
}
export { acknowledge };
