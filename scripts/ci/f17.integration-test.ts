import * as primary from "../../apps/web/app/api/v2/alcalen/postgres-object-store-partitioning-backup/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/storage-partitioning/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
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
  }
);
