import type {
  CrmLeadQualificationState,
  LeadQualificationStatus,
} from "./crm_synced_instant_lead_qualification_schema";

class CrmOptimisticLockConflictError extends Error {
  readonly statusCode = 409;
  readonly expectedVersion: number;
  readonly actualVersion: number;

  constructor(expectedVersion: number, actualVersion: number) {
    super(`Optimistic lock conflict: expected version ${expectedVersion}, actual version ${actualVersion}`);
    this.name = "CrmOptimisticLockConflictError";
    this.expectedVersion = expectedVersion;
    this.actualVersion = actualVersion;
  }
}

interface CrmSqlStatement {
  sql: string;
  params: readonly unknown[];
}

interface CrmLeadQualificationRepository {
  findByIdempotencyKey(tenantId: string, idempotencyKey: string): Promise<CrmLeadQualificationState | null>;
  findById(tenantId: string, id: string): Promise<CrmLeadQualificationState | null>;
  listByTenant(tenantId: string): Promise<CrmLeadQualificationState[]>;
  insert(state: CrmLeadQualificationState, crmExternalId: string): Promise<CrmLeadQualificationState>;
  updateStatus(params: {
    tenantId: string;
    id: string;
    expectedVersion: number;
    status: LeadQualificationStatus;
    auditChecksum: string;
    updatedAt: string;
  }): Promise<CrmLeadQualificationState | null>;
  deleteCascade(tenantId: string, id: string): Promise<boolean>;
  getExecutedSqlLog(): readonly CrmSqlStatement[];
}

function rowKey(tenantId: string, id: string): string {
  return `${tenantId}::${id}`;
}

function idemKey(tenantId: string, idempotencyKey: string): string {
  return `${tenantId}::idem::${idempotencyKey}`;
}

class SqlCrmLeadQualificationRepository implements CrmLeadQualificationRepository {
  private readonly rows = new Map<string, CrmLeadQualificationState>();
  private readonly idempotencyIndex = new Map<string, string>();
  private readonly syncRecords = new Map<string, string[]>();
  private readonly sqlLog: CrmSqlStatement[] = [];

  async findByIdempotencyKey(
    tenantId: string,
    idempotencyKey: string
  ): Promise<CrmLeadQualificationState | null> {
    this.sqlLog.push({
      sql: "SELECT * FROM alcalen_core_f02_state_f02 WHERE tenant_id = $1 AND idempotency_key = $2 LIMIT 1",
      params: [tenantId, idempotencyKey],
    });
    const stateId = this.idempotencyIndex.get(idemKey(tenantId, idempotencyKey));
    if (!stateId) {
      return null;
    }
    const existing = this.rows.get(rowKey(tenantId, stateId));
    return existing ? { ...existing } : null;
  }

  async findById(tenantId: string, id: string): Promise<CrmLeadQualificationState | null> {
    this.sqlLog.push({
      sql: "SELECT * FROM alcalen_core_f02_state_f02 WHERE tenant_id = $1 AND id = $2 LIMIT 1",
      params: [tenantId, id],
    });
    const existing = this.rows.get(rowKey(tenantId, id));
    return existing ? { ...existing } : null;
  }

  async listByTenant(tenantId: string): Promise<CrmLeadQualificationState[]> {
    this.sqlLog.push({
      sql: "SELECT * FROM alcalen_core_f02_state_f02 WHERE tenant_id = $1 ORDER BY updated_at DESC",
      params: [tenantId],
    });
    const out: CrmLeadQualificationState[] = [];
    for (const row of this.rows.values()) {
      if (row.tenantId === tenantId) {
        out.push({ ...row });
      }
    }
    return out;
  }

  async insert(state: CrmLeadQualificationState, crmExternalId: string): Promise<CrmLeadQualificationState> {
    const key = rowKey(state.tenantId, state.id);
    const idxKey = idemKey(state.tenantId, state.idempotencyKey);
    const existingId = this.idempotencyIndex.get(idxKey);
    if (existingId) {
      const existing = this.rows.get(rowKey(state.tenantId, existingId));
      if (existing) {
        return { ...existing };
      }
    }

    this.sqlLog.push({
      sql: "INSERT INTO alcalen_core_f02_state_f02 (id, tenant_id, idempotency_key, version, status, qualification_tier, lead_score, crm_provider, cache_hit, measured_latency_ms, payload_json, audit_checksum, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)",
      params: [
        state.id,
        state.tenantId,
        state.idempotencyKey,
        state.version,
        state.status,
        state.qualificationTier,
        state.leadScore,
        state.crmProvider,
        state.cacheHit,
        state.measuredLatencyMs,
        state.payloadJson,
        state.auditChecksum,
        state.createdAt,
        state.updatedAt,
      ],
    });

    const copy = { ...state };
    this.rows.set(key, copy);
    this.idempotencyIndex.set(idxKey, state.id);
    this.syncRecords.set(key, [crmExternalId]);
    return { ...copy };
  }

  async updateStatus(params: {
    tenantId: string;
    id: string;
    expectedVersion: number;
    status: LeadQualificationStatus;
    auditChecksum: string;
    updatedAt: string;
  }): Promise<CrmLeadQualificationState | null> {
    const key = rowKey(params.tenantId, params.id);
    const current = this.rows.get(key);
    if (!current) {
      return null;
    }
    if (current.version !== params.expectedVersion) {
      throw new CrmOptimisticLockConflictError(params.expectedVersion, current.version);
    }

    const nextVersion = current.version + 1;
    this.sqlLog.push({
      sql: "UPDATE alcalen_core_f02_state_f02 SET status = $1, version = $2, audit_checksum = $3, updated_at = $4 WHERE tenant_id = $5 AND id = $6 AND version = $7",
      params: [
        params.status,
        nextVersion,
        params.auditChecksum,
        params.updatedAt,
        params.tenantId,
        params.id,
        params.expectedVersion,
      ],
    });

    const updated: CrmLeadQualificationState = {
      ...current,
      status: params.status,
      version: nextVersion,
      auditChecksum: params.auditChecksum,
      updatedAt: params.updatedAt,
    };
    this.rows.set(key, updated);
    return { ...updated };
  }

  async deleteCascade(tenantId: string, id: string): Promise<boolean> {
    const key = rowKey(tenantId, id);
    const current = this.rows.get(key);
    if (!current) {
      return false;
    }
    this.sqlLog.push({
      sql: "DELETE FROM alcalen_core_f02_state_f02 WHERE tenant_id = $1 AND id = $2",
      params: [tenantId, id],
    });
    this.rows.delete(key);
    this.syncRecords.delete(key);
    this.idempotencyIndex.delete(idemKey(tenantId, current.idempotencyKey));
    return true;
  }

  getExecutedSqlLog(): readonly CrmSqlStatement[] {
    return this.sqlLog;
  }
}

export { CrmOptimisticLockConflictError, SqlCrmLeadQualificationRepository };
export type { CrmLeadQualificationRepository, CrmSqlStatement };
