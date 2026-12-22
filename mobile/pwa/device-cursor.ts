import { createHash } from "node:crypto";
import type { PrismaTransaction } from "@calcom/prisma";
import { AlcalenDomainInvariantError } from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";
import type { OfflinePwaCreateInput } from "./offline_pwa_prisma_repository";

function conflict(): never {
  throw new AlcalenDomainInvariantError(
    409,
    "DEVICE_SEQUENCE_CONFLICT",
    "Reload the device cursor before submitting changes"
  );
}
function checksum(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
async function receiveBatch(
  tx: PrismaTransaction | undefined,
  tenantId: string,
  actorId: string,
  input: OfflinePwaCreateInput
) {
  if (!tx) throw Error("A transactional device queue is required");
  const featureKey = "f34:" + checksum([tenantId, actorId, input.deviceId]);
  const where = { tenantId, featureKey };
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${featureKey},0))`;
  const latest = await tx.alcalenCreateReceipt.findFirst({
    where: { ...where, idempotencyKey: { startsWith: "seq:" } },
    orderBy: { idempotencyKey: "desc" },
    select: { idempotencyKey: true },
  });
  const previous = latest ? Number(latest.idempotencyKey.slice(4)) : 0;
  if (input.lastSyncedSeq !== previous) conflict();
  const operations = new Map(input.pendingMutations.map((op) => [op.opId, op]));
  const sorted = Array.from(operations.values()).sort((a, b) => a.seq - b.seq);
  if (!sorted.length || sorted.some((op, index) => op.seq !== previous + index + 1)) conflict();
  const receivedThrough = sorted[sorted.length - 1].seq;
  const entries = sorted.map((op) => ({
    ...where,
    idempotencyKey: "op:" + checksum(op.opId),
    requestHash: checksum(op),
  }));
  // Keep append-only receipts after a batch record is removed. A new device must start at zero.
  entries.push({
    ...where,
    idempotencyKey: "seq:" + String(receivedThrough).padStart(16, "0"),
    requestHash: checksum(sorted),
  });
  const { count } = await tx.alcalenCreateReceipt.createMany({ data: entries, skipDuplicates: true });
  if (count !== entries.length) conflict();
  return { receivedThrough, deliveryState: "RECEIVED" };
}
export { receiveBatch, conflict };
