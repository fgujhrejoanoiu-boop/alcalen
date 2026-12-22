import type { HipaaAuditLink, HipaaSlotState } from "./hipaa_safe_clinical_appointment_slots_schema";
import { HipaaAuditLinkSchema, HipaaSlotStateSchema } from "./hipaa_safe_clinical_appointment_slots_schema";

const GENESIS_AUDIT_HASH = "0".repeat(64);

class OptimisticLockConflictError extends Error {
  public readonly slotId: string;
  public readonly expectedVersion: number;
  public readonly actualVersion: number;

  public constructor(slotId: string, expectedVersion: number, actualVersion: number) {
    super(
      `Optimistic lock conflict for slot ${slotId}: expected version ${expectedVersion}, actual version ${actualVersion}`
    );
    this.name = "OptimisticLockConflictError";
    this.slotId = slotId;
    this.expectedVersion = expectedVersion;
    this.actualVersion = actualVersion;
  }
}

class HipaaSlotNotFoundError extends Error {
  public readonly slotId: string;

  public constructor(slotId: string) {
    super(`HIPAA clinical slot not found: ${slotId}`);
    this.name = "HipaaSlotNotFoundError";
    this.slotId = slotId;
  }
}

interface SqlQueryExecutor {
  query<TRow extends Record<string, unknown>>(
    sql: string,
    params: readonly unknown[]
  ): Promise<readonly TRow[]>;
}

interface UpdateSlotTransition {
  nextState: HipaaSlotState;
  auditLink: HipaaAuditLink;
}

interface HipaaClinicalSlotRepository {
  findById(tenantId: string, id: string): Promise<HipaaSlotState | null>;
  findByIdempotencyKey(tenantId: string, idempotencyKey: string): Promise<HipaaSlotState | null>;
  listByTenant(tenantId: string, limit?: number): Promise<readonly HipaaSlotState[]>;
  createWithAudit(state: HipaaSlotState, auditLink: HipaaAuditLink): Promise<HipaaSlotState>;
  updateWithOptimisticLock(
    tenantId: string,
    id: string,
    expectedVersion: number,
    buildTransition: (current: HipaaSlotState) => UpdateSlotTransition
  ): Promise<HipaaSlotState>;
  deleteCascade(tenantId: string, id: string): Promise<boolean>;
  getAuditChain(tenantId: string, slotStateId?: string): Promise<readonly HipaaAuditLink[]>;
  getLatestAuditHash(tenantId: string): Promise<string>;
  getNextAuditSequence(tenantId: string): Promise<number>;
  existsForAnyTenant(id: string): Promise<boolean>;
}

interface StateRow extends Record<string, unknown> {
  id: string;
  tenant_id: string;
  idempotency_key: string;
  version: number;
  status: string;
  provider_id: string;
  slot_start_iso: string;
  slot_end_iso: string;
  encrypted_phi_blob: string;
  phi_iv: string;
  phi_auth_tag: string;
  prev_audit_hash: string;
  audit_checksum: string;
  policy_digest: string;
  degraded_mode: boolean;
  created_at: string;
  updated_at: string;
}

interface AuditRow extends Record<string, unknown> {
  id: string;
  tenant_id: string;
  slot_state_id: string;
  sequence_no: number;
  action: string;
  actor_id: string;
  prev_audit_hash: string;
  audit_checksum: string;
  policy_digest: string;
  degraded_mode: boolean;
  latency_ms: number;
  created_at: string;
}

function mapStateRow(row: StateRow): HipaaSlotState {
  return HipaaSlotStateSchema.parse({
    id: row.id,
    tenantId: row.tenant_id,
    idempotencyKey: row.idempotency_key,
    version: Number(row.version),
    status: row.status,
    providerId: row.provider_id,
    slotStartIso: new Date(row.slot_start_iso).toISOString(),
    slotEndIso: new Date(row.slot_end_iso).toISOString(),
    encryptedPhiBlob: row.encrypted_phi_blob,
    phiIv: row.phi_iv,
    phiAuthTag: row.phi_auth_tag,
    prevAuditHash: row.prev_audit_hash,
    auditChecksum: row.audit_checksum,
    policyDigest: row.policy_digest,
    degradedMode: Boolean(row.degraded_mode),
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  });
}

function mapAuditRow(row: AuditRow): HipaaAuditLink {
  return HipaaAuditLinkSchema.parse({
    id: row.id,
    tenantId: row.tenant_id,
    slotStateId: row.slot_state_id,
    sequenceNo: Number(row.sequence_no),
    action: row.action,
    actorId: row.actor_id,
    prevAuditHash: row.prev_audit_hash,
    auditChecksum: row.audit_checksum,
    policyDigest: row.policy_digest,
    degradedMode: Boolean(row.degraded_mode),
    latencyMs: Number(row.latency_ms),
    createdAt: new Date(row.created_at).toISOString(),
  });
}

function compositeKey(tenantId: string, key: string): string {
  return `${tenantId}::${key}`;
}

class SqlHipaaClinicalSlotRepository implements HipaaClinicalSlotRepository {
  private readonly executor: SqlQueryExecutor | null;
  private readonly statesByTenantAndId = new Map<string, HipaaSlotState>();
  private readonly idByTenantAndIdempotency = new Map<string, string>();
  private readonly auditChainsByTenant = new Map<string, HipaaAuditLink[]>();
  private readonly tenantBySlotId = new Map<string, string>();

  public constructor(executor?: SqlQueryExecutor) {
    this.executor = executor ?? null;
  }

  public async findById(tenantId: string, id: string): Promise<HipaaSlotState | null> {
    if (this.executor !== null) {
      const rows = await this.executor.query<StateRow>(
        `SELECT id, tenant_id, idempotency_key, version, status, provider_id,
                slot_start_iso, slot_end_iso, encrypted_phi_blob, phi_iv,
                phi_auth_tag, prev_audit_hash, audit_checksum, policy_digest,
                degraded_mode, created_at, updated_at
         FROM alcalen_core_f05_state_f05
         WHERE tenant_id = $1 AND id = $2
         LIMIT 1`,
        [tenantId, id]
      );
      return rows.length > 0 ? mapStateRow(rows[0]) : null;
    }

    const found = this.statesByTenantAndId.get(compositeKey(tenantId, id));
    return found !== undefined ? { ...found } : null;
  }

  public async findByIdempotencyKey(
    tenantId: string,
    idempotencyKey: string
  ): Promise<HipaaSlotState | null> {
    if (this.executor !== null) {
      const rows = await this.executor.query<StateRow>(
        `SELECT id, tenant_id, idempotency_key, version, status, provider_id,
                slot_start_iso, slot_end_iso, encrypted_phi_blob, phi_iv,
                phi_auth_tag, prev_audit_hash, audit_checksum, policy_digest,
                degraded_mode, created_at, updated_at
         FROM alcalen_core_f05_state_f05
         WHERE tenant_id = $1 AND idempotency_key = $2
         LIMIT 1`,
        [tenantId, idempotencyKey]
      );
      return rows.length > 0 ? mapStateRow(rows[0]) : null;
    }

    const id = this.idByTenantAndIdempotency.get(compositeKey(tenantId, idempotencyKey));
    if (id === undefined) {
      return null;
    }
    return this.findById(tenantId, id);
  }

  public async listByTenant(tenantId: string, limit = 50): Promise<readonly HipaaSlotState[]> {
    const safeLimit = Math.max(1, Math.min(200, Math.trunc(limit)));

    if (this.executor !== null) {
      const rows = await this.executor.query<StateRow>(
        `SELECT id, tenant_id, idempotency_key, version, status, provider_id,
                slot_start_iso, slot_end_iso, encrypted_phi_blob, phi_iv,
                phi_auth_tag, prev_audit_hash, audit_checksum, policy_digest,
                degraded_mode, created_at, updated_at
         FROM alcalen_core_f05_state_f05
         WHERE tenant_id = $1
         ORDER BY created_at DESC
         LIMIT $2`,
        [tenantId, safeLimit]
      );
      return rows.map(mapStateRow);
    }

    const items: HipaaSlotState[] = [];
    for (const state of this.statesByTenantAndId.values()) {
      if (state.tenantId === tenantId) {
        items.push({ ...state });
      }
    }
    items.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    return items.slice(0, safeLimit);
  }

  public async createWithAudit(state: HipaaSlotState, auditLink: HipaaAuditLink): Promise<HipaaSlotState> {
    const validatedState = HipaaSlotStateSchema.parse(state);
    const validatedAudit = HipaaAuditLinkSchema.parse(auditLink);

    if (validatedState.tenantId !== validatedAudit.tenantId) {
      throw new Error("Audit link tenantId must match slot state tenantId");
    }

    const existingIdempotent = await this.findByIdempotencyKey(
      validatedState.tenantId,
      validatedState.idempotencyKey
    );
    if (existingIdempotent !== null) {
      return existingIdempotent;
    }

    if (this.executor !== null) {
      await this.executor.query(
        `INSERT INTO alcalen_core_f05_state_f05 (
           id, tenant_id, idempotency_key, version, status, provider_id,
           slot_start_iso, slot_end_iso, encrypted_phi_blob, phi_iv,
           phi_auth_tag, prev_audit_hash, audit_checksum, policy_digest,
           degraded_mode, created_at, updated_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6,
           $7, $8, $9, $10,
           $11, $12, $13, $14,
           $15, $16, $17
         )`,
        [
          validatedState.id,
          validatedState.tenantId,
          validatedState.idempotencyKey,
          validatedState.version,
          validatedState.status,
          validatedState.providerId,
          validatedState.slotStartIso,
          validatedState.slotEndIso,
          validatedState.encryptedPhiBlob,
          validatedState.phiIv,
          validatedState.phiAuthTag,
          validatedState.prevAuditHash,
          validatedState.auditChecksum,
          validatedState.policyDigest,
          validatedState.degradedMode,
          validatedState.createdAt,
          validatedState.updatedAt,
        ]
      );

      await this.executor.query(
        `INSERT INTO alcalen_core_f05_audit_chain (
           id, tenant_id, slot_state_id, sequence_no, action, actor_id,
           prev_audit_hash, audit_checksum, policy_digest, degraded_mode,
           latency_ms, created_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6,
           $7, $8, $9, $10,
           $11, $12
         )`,
        [
          validatedAudit.id,
          validatedAudit.tenantId,
          validatedAudit.slotStateId,
          validatedAudit.sequenceNo,
          validatedAudit.action,
          validatedAudit.actorId,
          validatedAudit.prevAuditHash,
          validatedAudit.auditChecksum,
          validatedAudit.policyDigest,
          validatedAudit.degradedMode,
          validatedAudit.latencyMs,
          validatedAudit.createdAt,
        ]
      );

      return validatedState;
    }

    this.statesByTenantAndId.set(compositeKey(validatedState.tenantId, validatedState.id), {
      ...validatedState,
    });
    this.idByTenantAndIdempotency.set(
      compositeKey(validatedState.tenantId, validatedState.idempotencyKey),
      validatedState.id
    );
    this.tenantBySlotId.set(validatedState.id, validatedState.tenantId);

    const tenantChain = this.auditChainsByTenant.get(validatedAudit.tenantId) ?? [];
    tenantChain.push({ ...validatedAudit });
    this.auditChainsByTenant.set(validatedAudit.tenantId, tenantChain);

    return { ...validatedState };
  }

  public async updateWithOptimisticLock(
    tenantId: string,
    id: string,
    expectedVersion: number,
    buildTransition: (current: HipaaSlotState) => UpdateSlotTransition
  ): Promise<HipaaSlotState> {
    const current = await this.findById(tenantId, id);
    if (current === null) {
      throw new HipaaSlotNotFoundError(id);
    }

    if (current.version !== expectedVersion) {
      throw new OptimisticLockConflictError(id, expectedVersion, current.version);
    }

    const { nextState, auditLink } = buildTransition(current);
    const validatedState = HipaaSlotStateSchema.parse(nextState);
    const validatedAudit = HipaaAuditLinkSchema.parse(auditLink);

    if (validatedState.version !== expectedVersion + 1) {
      throw new OptimisticLockConflictError(id, expectedVersion + 1, validatedState.version);
    }

    if (this.executor !== null) {
      const updatedRows = await this.executor.query<StateRow>(
        `UPDATE alcalen_core_f05_state_f05
         SET version = $3,
             status = $4,
             slot_start_iso = $5,
             slot_end_iso = $6,
             encrypted_phi_blob = $7,
             phi_iv = $8,
             phi_auth_tag = $9,
             prev_audit_hash = $10,
             audit_checksum = $11,
             policy_digest = $12,
             degraded_mode = $13,
             updated_at = $14
         WHERE tenant_id = $1 AND id = $2 AND version = $15
         RETURNING id, tenant_id, idempotency_key, version, status, provider_id,
                   slot_start_iso, slot_end_iso, encrypted_phi_blob, phi_iv,
                   phi_auth_tag, prev_audit_hash, audit_checksum, policy_digest,
                   degraded_mode, created_at, updated_at`,
        [
          tenantId,
          id,
          validatedState.version,
          validatedState.status,
          validatedState.slotStartIso,
          validatedState.slotEndIso,
          validatedState.encryptedPhiBlob,
          validatedState.phiIv,
          validatedState.phiAuthTag,
          validatedState.prevAuditHash,
          validatedState.auditChecksum,
          validatedState.policyDigest,
          validatedState.degradedMode,
          validatedState.updatedAt,
          expectedVersion,
        ]
      );

      if (updatedRows.length === 0) {
        const latest = await this.findById(tenantId, id);
        throw new OptimisticLockConflictError(id, expectedVersion, latest ? latest.version : -1);
      }

      await this.executor.query(
        `INSERT INTO alcalen_core_f05_audit_chain (
           id, tenant_id, slot_state_id, sequence_no, action, actor_id,
           prev_audit_hash, audit_checksum, policy_digest, degraded_mode,
           latency_ms, created_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6,
           $7, $8, $9, $10,
           $11, $12
         )`,
        [
          validatedAudit.id,
          validatedAudit.tenantId,
          validatedAudit.slotStateId,
          validatedAudit.sequenceNo,
          validatedAudit.action,
          validatedAudit.actorId,
          validatedAudit.prevAuditHash,
          validatedAudit.auditChecksum,
          validatedAudit.policyDigest,
          validatedAudit.degradedMode,
          validatedAudit.latencyMs,
          validatedAudit.createdAt,
        ]
      );

      return mapStateRow(updatedRows[0]);
    }

    this.statesByTenantAndId.set(compositeKey(tenantId, id), {
      ...validatedState,
    });
    const tenantChain = this.auditChainsByTenant.get(tenantId) ?? [];
    tenantChain.push({ ...validatedAudit });
    this.auditChainsByTenant.set(tenantId, tenantChain);

    return { ...validatedState };
  }

  public async deleteCascade(tenantId: string, id: string): Promise<boolean> {
    if (this.executor !== null) {
      const deleted = await this.executor.query<{ id: string }>(
        `DELETE FROM alcalen_core_f05_state_f05
         WHERE tenant_id = $1 AND id = $2
         RETURNING id`,
        [tenantId, id]
      );
      return deleted.length > 0;
    }

    const key = compositeKey(tenantId, id);
    const existing = this.statesByTenantAndId.get(key);
    if (existing === undefined) {
      return false;
    }

    this.statesByTenantAndId.delete(key);
    this.idByTenantAndIdempotency.delete(compositeKey(tenantId, existing.idempotencyKey));
    this.tenantBySlotId.delete(id);

    const chain = this.auditChainsByTenant.get(tenantId);
    if (chain !== undefined) {
      const remaining = chain.filter((entry) => entry.slotStateId !== id);
      this.auditChainsByTenant.set(tenantId, remaining);
    }

    return true;
  }

  public async getAuditChain(tenantId: string, slotStateId?: string): Promise<readonly HipaaAuditLink[]> {
    if (this.executor !== null) {
      const rows =
        slotStateId !== undefined
          ? await this.executor.query<AuditRow>(
              `SELECT id, tenant_id, slot_state_id, sequence_no, action, actor_id,
                      prev_audit_hash, audit_checksum, policy_digest, degraded_mode,
                      latency_ms, created_at
               FROM alcalen_core_f05_audit_chain
               WHERE tenant_id = $1 AND slot_state_id = $2
               ORDER BY sequence_no ASC`,
              [tenantId, slotStateId]
            )
          : await this.executor.query<AuditRow>(
              `SELECT id, tenant_id, slot_state_id, sequence_no, action, actor_id,
                      prev_audit_hash, audit_checksum, policy_digest, degraded_mode,
                      latency_ms, created_at
               FROM alcalen_core_f05_audit_chain
               WHERE tenant_id = $1
               ORDER BY sequence_no ASC`,
              [tenantId]
            );
      return rows.map(mapAuditRow);
    }

    const chain = this.auditChainsByTenant.get(tenantId) ?? [];
    const filtered =
      slotStateId !== undefined ? chain.filter((entry) => entry.slotStateId === slotStateId) : chain;
    return filtered.map((entry) => ({ ...entry }));
  }

  public async getLatestAuditHash(tenantId: string): Promise<string> {
    const chain = await this.getAuditChain(tenantId);
    if (chain.length === 0) {
      return GENESIS_AUDIT_HASH;
    }
    return chain[chain.length - 1].auditChecksum;
  }

  public async getNextAuditSequence(tenantId: string): Promise<number> {
    const chain = await this.getAuditChain(tenantId);
    if (chain.length === 0) {
      return 1;
    }
    return chain[chain.length - 1].sequenceNo + 1;
  }

  public async existsForAnyTenant(id: string): Promise<boolean> {
    if (this.executor !== null) {
      const rows = await this.executor.query<{ id: string }>(
        `SELECT id FROM alcalen_core_f05_state_f05 WHERE id = $1 LIMIT 1`,
        [id]
      );
      return rows.length > 0;
    }
    return this.tenantBySlotId.has(id);
  }
}

export {
  GENESIS_AUDIT_HASH,
  HipaaSlotNotFoundError,
  OptimisticLockConflictError,
  SqlHipaaClinicalSlotRepository,
};
export type { HipaaClinicalSlotRepository, SqlQueryExecutor, UpdateSlotTransition };
