import { createHash, createHmac, createPublicKey, verify } from "node:crypto";
import { z } from "zod";
import type { AlcalenRole, GuardDecision } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { runtimeEnv } from "../../apps/api/v2/src/modules/alcalen/alcalen-env";
import type { AlcalenBatch4PrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import type {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  AlcalenDomainInvariantError,
  createAlcalenFeatureRouteHandlers,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const SLA_READ_P95_BUDGET_MS = 90;
const MIN_RETENTION_DAYS = 7;
const MAX_RETENTION_DAYS = 3650;

const region = z.string().regex(/^[a-z][a-z0-9-]{1,39}$/);
const keyId = z.string().regex(/^[A-Za-z0-9_:/.-]{1,256}$/);
const snapshotSchema = z
  .object({
    objectKey: z
      .string()
      .regex(/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*\.[a-zA-Z0-9]{1,12}$/)
      .max(512),
    region,
    keyId,
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    sizeBytes: z.number().int().positive().safe(),
    snapshotAt: z.string().datetime(),
    walThrough: z.string().datetime(),
    signature: z.string().regex(/^[0-9a-f]{128}$/),
  })
  .strict();
const policies = z.array(
  z
    .object({
      tenantId: z.string().min(1),
      region,
      keyId,
      bucket: z.string().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/),
      minRetentionDays: z.number().int().min(MIN_RETENTION_DAYS),
      maxRetentionDays: z.number().int().max(MAX_RETENTION_DAYS),
      publicKey: z.string().startsWith("-----BEGIN PUBLIC KEY-----"),
    })
    .strict()
    .refine((p) => p.minRetentionDays <= p.maxRetentionDays)
);

const storagePartitionCreateSchema = z.object({
  snapshotEvidence: snapshotSchema.optional(),
  restored: z.never().optional(),
  encrypted: z.never().optional(),
  tableName: z
    .string()
    .min(2)
    .max(48)
    .regex(/^[a-z][a-z0-9_]*$/),
  shardCount: z.number().int().min(1).max(4096).default(16),
  partitionMonth: z.string().regex(/^\d{4}[_-](0[1-9]|1[0-2])$/),
  backupBucket: z.string().min(3).max(128),
  pitrTargetIso: z.string().datetime().optional(),
  retentionDays: z.number().int().min(MIN_RETENTION_DAYS).max(MAX_RETENTION_DAYS).default(90),
  p95ReadLatencyMs: z.number().nonnegative().default(42),
  idempotencyKey: z.string().min(4).optional(),
  dependencyNodes: z.array(z.string()).optional(),
  dependencyEdges: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
});

const storagePartitionUpdateSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["ACTIVE", "ARCHIVED", "DEGRADED_FALLBACK"]).optional(),
  retentionDays: z.never().optional(),
  p95ReadLatencyMs: z.number().nonnegative().optional(),
});

type StoragePartitionCreateInput = z.infer<typeof storagePartitionCreateSchema>;
type StoragePartitionUpdateInput = z.infer<typeof storagePartitionUpdateSchema>;

interface StoragePartitionPrismaDeps {
  prisma: Pick<AlcalenBatch4PrismaClient, "alcalenStoragePartitionCatalogF17" | "alcalenUsageLedger">;
  resolveAuth: (req: {
    headers: Record<string, string | string[] | undefined>;
    requestedTenantId?: string;
    requiredRoles?: readonly AlcalenRole[];
  }) => Promise<GuardDecision>;
  signingSecret: string;
  circuitBreaker?: TenantCircuitBreaker;
  rateLimiter?: TenantTokenBucketLimiter;
}

function computeTenantShardBucket(tenantId: string, shardCount: number): number {
  const digestHex = createHash("sha256").update(tenantId).digest("hex");
  const hashInt = Number.parseInt(digestHex.slice(0, 8), 16);
  return hashInt % shardCount;
}

function buildTimeRangePartitionKey(tableName: string, bucket: number, partitionMonth: string): string {
  const normalizedMonth = partitionMonth.replace("-", "_");
  return `${tableName}_p${bucket}_${normalizedMonth}`;
}

function computePitrBackupChecksum(params: {
  tenantId: string;
  partitionKey: string;
  backupBucket: string;
  pitrTargetIso: string;
  retentionDays: number;
  signingSecret: string;
}): string {
  const material = [
    params.tenantId,
    params.partitionKey,
    params.backupBucket,
    params.pitrTargetIso,
    String(params.retentionDays),
  ];
  return createHmac("sha256", params.signingSecret).update(JSON.stringify(material)).digest("hex");
}

function evaluateRetentionPolicy(retentionDays: number): {
  retentionPolicyValid: boolean;
  minRetentionDays: number;
  maxRetentionDays: number;
} {
  const retentionPolicyValid = retentionDays >= MIN_RETENTION_DAYS && retentionDays <= MAX_RETENTION_DAYS;
  return {
    retentionPolicyValid,
    minRetentionDays: MIN_RETENTION_DAYS,
    maxRetentionDays: MAX_RETENTION_DAYS,
  };
}

function snapshotStatement(tenantId: string, partitionKey: string, input: StoragePartitionCreateInput) {
  const snap = input.snapshotEvidence;
  if (!snap) throw Error("Snapshot evidence is required");
  return Buffer.from(
    JSON.stringify([
      "alcalen.snapshot.v1",
      tenantId,
      partitionKey,
      input.shardCount,
      input.backupBucket,
      input.retentionDays,
      input.pitrTargetIso,
      snap.objectKey,
      snap.region,
      snap.keyId,
      snap.sha256,
      snap.sizeBytes,
      snap.snapshotAt,
      snap.walThrough,
    ])
  );
}
function validateSnapshot(input: StoragePartitionCreateInput, tenantId: string, partitionKey: string) {
  const snap = input.snapshotEvidence;
  const configured = runtimeEnv.ALCALEN_STORAGE_POLICIES;
  if (!configured && !snap) return { recoveryState: "CATALOG_ONLY" };
  let entries: z.infer<typeof policies>;
  try {
    entries = policies.parse(JSON.parse(configured ?? "")).filter((p) => p.tenantId === tenantId);
  } catch {
    throw new AlcalenDomainInvariantError(503, "STORAGE_POLICY_INVALID", "Storage policy unavailable");
  }
  const policy = entries[0];
  if (
    entries.length !== 1 ||
    !policy ||
    input.backupBucket !== policy.bucket ||
    input.retentionDays < policy.minRetentionDays ||
    input.retentionDays > policy.maxRetentionDays
  )
    throw new AlcalenDomainInvariantError(
      403,
      "STORAGE_OUTSIDE_POLICY",
      "Check tenant bucket and retention policy"
    );
  if (!snap)
    return { recoveryState: "REQUIRES_SNAPSHOT", requiredRegion: policy.region, requiredKeyId: policy.keyId };
  if (
    snap.region !== policy.region ||
    snap.keyId !== policy.keyId ||
    !snap.objectKey.startsWith(tenantId + "/")
  )
    throw new AlcalenDomainInvariantError(
      403,
      "SNAPSHOT_OUTSIDE_POLICY",
      "Check snapshot location and encryption policy"
    );
  const start = Date.parse(snap.snapshotAt),
    end = Date.parse(snap.walThrough),
    now = Date.now();
  const target = Date.parse(input.pitrTargetIso ?? "");
  if (!(start >= now - input.retentionDays * 86400000 && start <= target && target <= end && end <= now))
    throw new AlcalenDomainInvariantError(
      422,
      "NO_RECOVERY_WINDOW",
      "Requested recovery time falls outside the retained snapshot and log interval"
    );
  let verified = false;
  try {
    const key = createPublicKey(policy.publicKey);
    if (key.asymmetricKeyType !== "ed25519") throw Error("Wrong key type");
    verified = verify(
      null,
      snapshotStatement(tenantId, partitionKey, input),
      key,
      Buffer.from(snap.signature, "hex")
    );
  } catch {
    throw new AlcalenDomainInvariantError(503, "STORAGE_KEY_INVALID", "Storage verification unavailable");
  }
  if (!verified)
    throw new AlcalenDomainInvariantError(403, "INVALID_SNAPSHOT_PROOF", "Snapshot evidence is untrusted");
  return { recoveryState: "ATTESTED", snapshotEvidence: snap };
}
function createStoragePartitionPrismaRouteHandlers(deps: StoragePartitionPrismaDeps) {
  class LifecycleRepository extends PrismaAlcalenStateRepository {
    override async updateWithOptimisticLock(
      params: Parameters<PrismaAlcalenStateRepository["updateWithOptimisticLock"]>[0]
    ) {
      const row = await this.findActiveById(params.tenantId, params.id);
      if (!row) return { updated: false, reason: "NOT_FOUND" } as const;
      const conflict = { updated: false, reason: "VERSION_CONFLICT" } as const;
      if (row.version !== params.expectedVersion) return conflict;
      if (row.status === "ARCHIVED") return conflict;
      const latency = params.payload.p95ReadLatencyMs;
      if (typeof latency === "number")
        return super.updateWithOptimisticLock({
          ...params,
          payload: { ...params.payload, slaReadP95Compliant: latency < SLA_READ_P95_BUDGET_MS },
        });
      return super.updateWithOptimisticLock(params);
    }
  }
  const repository = new LifecycleRepository(
    "R18-F17",
    deps.prisma.alcalenStoragePartitionCatalogF17,
    deps.prisma.alcalenUsageLedger
  );

  return createAlcalenFeatureRouteHandlers<StoragePartitionCreateInput, StoragePartitionUpdateInput>({
    featureId: "R18-F17",
    eventType: "com.meridian.r18.postgres_object_store_partitioning_backup.v1",
    routePath: "/api/v2/alcalen/storage-partitioning",
    repository,
    resolveAuth: deps.resolveAuth,
    signingSecret: deps.signingSecret,
    createSchema: storagePartitionCreateSchema,
    updateSchema: storagePartitionUpdateSchema,
    circuitBreaker: deps.circuitBreaker,
    rateLimiter: deps.rateLimiter,
    extractDag: (input) =>
      input.dependencyNodes && input.dependencyEdges
        ? { nodes: input.dependencyNodes, edges: input.dependencyEdges }
        : null,
    computeDomainPayload: (input, actor, degraded) => {
      const shardBucket = computeTenantShardBucket(actor.tenantId, input.shardCount);
      const partitionKey = buildTimeRangePartitionKey(input.tableName, shardBucket, input.partitionMonth);
      const pitrTargetIso = input.pitrTargetIso ?? new Date().toISOString();
      const backupChecksumSha256 = computePitrBackupChecksum({
        tenantId: actor.tenantId,
        partitionKey,
        backupBucket: input.backupBucket,
        pitrTargetIso,
        retentionDays: input.retentionDays,
        signingSecret: deps.signingSecret,
      });
      const retentionPolicy = evaluateRetentionPolicy(input.retentionDays);
      const slaReadP95Compliant = input.p95ReadLatencyMs < SLA_READ_P95_BUDGET_MS;

      return {
        ...validateSnapshot(input, actor.tenantId, partitionKey),
        contractVersion: "internal.core.v1",
        tableName: input.tableName,
        shardCount: input.shardCount,
        shardBucket,
        partitionKey,
        backupBucket: input.backupBucket,
        pitrTargetIso,
        backupChecksumSha256,
        retentionDays: input.retentionDays,
        retentionPolicyValid: retentionPolicy.retentionPolicyValid,
        p95ReadLatencyMs: input.p95ReadLatencyMs,
        slaReadP95BudgetMs: SLA_READ_P95_BUDGET_MS,
        slaReadP95Compliant,
        degradedFallback: degraded,
      };
    },
  });
}

export {
  snapshotStatement,
  buildTimeRangePartitionKey,
  computePitrBackupChecksum,
  computeTenantShardBucket,
  createStoragePartitionPrismaRouteHandlers,
  evaluateRetentionPolicy,
  storagePartitionCreateSchema,
  storagePartitionUpdateSchema,
};
export type { StoragePartitionCreateInput, StoragePartitionPrismaDeps, StoragePartitionUpdateInput };
