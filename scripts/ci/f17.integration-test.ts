import { expect } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/postgres-object-store-partitioning-backup/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/storage-partitioning/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F17",
  ["postgres-object-store-partitioning-backup", primary],
  ["storage-partitioning", alias],
  {
    tableName: "bookings_events",
    shardCount: 32,
    partitionMonth: "2026_12",
    backupBucket: "s3-alcalen-pitr-prod",
    pitrTargetIso: "2026-12-19T04:00:00.000Z",
    retentionDays: 90,
    p95ReadLatencyMs: 64.5,
    dependencyNodes: ["wal_archive", "base_backup", "catalog_commit"],
    dependencyEdges: [
      { from: "wal_archive", to: "base_backup" },
      { from: "base_backup", to: "catalog_commit" },
    ],
  },
  {
    invalid: [
      [{ pitrTargetIso: "not-a-real-date" }, 400],
      [{ retentionDays: 6 }, 400],
      [{ retentionDays: 3651 }, 400],
    ],
  },
  {
    "prevents restore forgery and retention changes while tracking latency at its strict boundary": async ({
      create,
      patch,
    }) => {
      const row = await create();
      await patch(row, { status: "RESTORING" }, 400);
      await patch(row, { retentionDays: 1 }, 400);
      const fast = await patch(row, { p95ReadLatencyMs: 89 });
      expect(JSON.parse(fast.payloadJson).slaReadP95Compliant).toBe(true);
      const slow = await patch(fast, { p95ReadLatencyMs: 90, status: "ARCHIVED" });
      expect(JSON.parse(slow.payloadJson).slaReadP95Compliant).toBe(false);
      await patch(slow, { p95ReadLatencyMs: 10 }, 409);
    },
  }
);
