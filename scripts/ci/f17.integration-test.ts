import { generateKeyPairSync, sign } from "node:crypto";
import { expect, vi } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/postgres-object-store-partitioning-backup/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/storage-partitioning/route";
import {
  buildTimeRangePartitionKey,
  computeTenantShardBucket,
  snapshotStatement,
  storagePartitionCreateSchema,
} from "../../db/storage/storage_partition_prisma_repository";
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
    "requires a trusted tenant snapshot and retained WAL window before attestation": async ({
      send,
      tenantId,
    }) => {
      const { privateKey, publicKey } = generateKeyPairSync("ed25519");
      const policy = {
        tenantId,
        bucket: "acme-backup",
        region: "eu-central-1",
        keyId: "vault/backup",
        minRetentionDays: 30,
        maxRetentionDays: 100,
        publicKey: publicKey.export({ format: "pem", type: "spki" }).toString(),
      };
      const ago = (n: number) => new Date(Date.now() - n).toISOString();
      const snap = {
        objectKey: tenantId + "/2026/base.bin",
        keyId: policy.keyId,
        region: policy.region,
        sha256: "a".repeat(64),
        sizeBytes: 100,
        snapshotAt: ago(90000),
        walThrough: ago(30000),
        signature: "0".repeat(128),
      };
      const input = storagePartitionCreateSchema.parse({
        tableName: "bookings_events",
        partitionMonth: "2026-12",
        backupBucket: policy.bucket,
        pitrTargetIso: ago(50000),
        snapshotEvidence: snap,
      });
      const partition = buildTimeRangePartitionKey(
        input.tableName,
        computeTenantShardBucket(tenantId, input.shardCount),
        input.partitionMonth
      );
      snap.signature = sign(null, snapshotStatement(tenantId, partition, input), privateKey).toString("hex");
      const post = (changes = {}, evidence = {}) =>
        send(["storage-partitioning", alias], "POST", {
          ...input,
          ...changes,
          snapshotEvidence: { ...snap, ...evidence },
        });
      vi.stubEnv("ALCALEN_STORAGE_POLICIES", "{");
      expect((await post()).status).toBe(503);
      vi.stubEnv("ALCALEN_STORAGE_POLICIES", JSON.stringify([{ ...policy, tenantId: "different" }]));
      expect((await post()).status).toBe(403);
      vi.stubEnv("ALCALEN_STORAGE_POLICIES", JSON.stringify([policy]));
      for (const change of [
        { region: "us-west-2" },
        { keyId: "other" },
        { objectKey: "foreign/base.bin" },
        { sizeBytes: 99 },
        { sha256: "b".repeat(64) },
      ])
        expect((await post({}, change)).status).toBe(403);
      for (const change of [{ backupBucket: "foreign" }, { retentionDays: 101 }, { tableName: "audit" }])
        expect((await post(change)).status).toBe(403);
      expect((await post({ restored: true })).status).toBe(400);
      expect((await post({ pitrTargetIso: ago(1000) })).status).toBe(422);
      expect((await post({}, { snapshotAt: ago(92 * 86400000) })).status).toBe(422);
      const good = await post();
      expect(good.status).toBe(201);
      const row = (await good.json()).data;
      expect(JSON.parse(row.payloadJson)).toMatchObject({
        recoveryState: "ATTESTED",
        snapshotEvidence: snap,
      });
      expect(row.payloadJson).not.toContain("PUBLIC KEY");
      vi.stubEnv("ALCALEN_STORAGE_POLICIES", "[]");
      expect((await post()).status).toBe(403);
    },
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
