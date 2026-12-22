import { expect, it } from "vitest";
import {
  buildTimeRangePartitionKey,
  computePitrBackupChecksum,
  storagePartitionCreateSchema as schema,
} from "./storage_partition_prisma_repository";

const base = { tableName: "events", backupBucket: "backup", partitionMonth: "2024_02" };
it("normalizes month separators within the PostgreSQL identifier limit", () => {
  const key = buildTimeRangePartitionKey("a".repeat(48), 4095, "2024-02");
  expect(key.length).toBeLessThanOrEqual(63);
  expect(key).toEqual(buildTimeRangePartitionKey("a".repeat(48), 4095, "2024_02"));
});
it.each(["2024_00", "2024_13"])("rejects month %s", (partitionMonth) => {
  expect(schema.safeParse({ ...base, partitionMonth }).success).toBe(false);
});
it("binds restore metadata to the owner, key and tenant", () => {
  const input = {
    tenantId: "one",
    partitionKey: "events_p0_2024_02",
    backupBucket: "backup",
    pitrTargetIso: "2024-02-29T00:00:00Z",
    retentionDays: 90,
    signingSecret: "s",
  };
  for (const changed of [{ tenantId: "two" }, { signingSecret: "t" }, { retentionDays: 100 }])
    expect(computePitrBackupChecksum({ ...input, ...changed })).not.toEqual(computePitrBackupChecksum(input));
});
