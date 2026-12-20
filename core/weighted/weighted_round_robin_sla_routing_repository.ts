import type { WeightedRoutingState, WeightedRoutingStatus } from "./weighted_round_robin_sla_routing_schema";

class OptimisticLockConflictError extends Error {
  readonly statusCode = 409;
  readonly expectedVersion: number;
  readonly actualVersion: number;

  constructor(expectedVersion: number, actualVersion: number) {
    super(`Optimistic lock conflict: expected version ${expectedVersion}, actual version ${actualVersion}`);
    this.name = "OptimisticLockConflictError";
    this.expectedVersion = expectedVersion;
    this.actualVersion = actualVersion;
  }
}

interface SqlStatement {
  sql: string;
  params: readonly unknown[];
}

interface WeightedRoutingRepository {
  findByIdempotencyKey(tenantId: string, idempotencyKey: string): Promise<WeightedRoutingState | null>;
  findById(tenantId: string, id: string): Promise<WeightedRoutingState | null>;
  listByTenant(tenantId: string): Promise<WeightedRoutingState[]>;
  insert(state: WeightedRoutingState, poolHostIds: readonly string[]): Promise<WeightedRoutingState>;
  updateStatus(params: {
    tenantId: string;
    id: string;
    expectedVersion: number;
    status: WeightedRoutingStatus;
    auditChecksum: string;
    updatedAt: string;
  }): Promise<WeightedRoutingState | null>;
  deleteCascade(tenantId: string, id: string): Promise<boolean>;
  getExecutedSqlLog(): readonly SqlStatement[];
}

function compositeIdKey(tenantId: string, id: string): string {
  return `${tenantId}::${id}`;
}

function compositeIdemKey(tenantId: string, idempotencyKey: string): string {
  return `${tenantId}::idem::${idempotencyKey}`;
}

/**
 * SQL-backed repository abstraction enforcing composite tenant keys, idempotency deduplication,
 * optimistic version locking (409), and cascading deletion of associated routing pool rows.
 */
class SqlWeightedRoutingRepository implements WeightedRoutingRepository {
  private readonly rows = new Map<string, WeightedRoutingState>();
  private readonly idempotencyIndex = new Map<string, string>();
  private readonly poolRows = new Map<string, string[]>();
  private readonly sqlLog: SqlStatement[] = [];

  async findByIdempotencyKey(tenantId: string, idempotencyKey: string): Promise<WeightedRoutingState | null> {
    this.sqlLog.push({
      sql: "SELECT * FROM alcalen_core_f01_state_f01 WHERE tenant_id = $1 AND idempotency_key = $2 LIMIT 1",
      params: [tenantId, idempotencyKey],
    });
    const stateId = this.idempotencyIndex.get(compositeIdemKey(tenantId, idempotencyKey));
    if (!stateId) {
      return null;
    }
    const existing = this.rows.get(compositeIdKey(tenantId, stateId));
    return existing ? { ...existing } : null;
  }

  async findById(tenantId: string, id: string): Promise<WeightedRoutingState | null> {
    this.sqlLog.push({
      sql: "SELECT * FROM alcalen_core_f01_state_f01 WHERE tenant_id = $1 AND id = $2 LIMIT 1",
      params: [tenantId, id],
    });
    const existing = this.rows.get(compositeIdKey(tenantId, id));
    return existing ? { ...existing } : null;
  }

  async listByTenant(tenantId: string): Promise<WeightedRoutingState[]> {
    this.sqlLog.push({
      sql: "SELECT * FROM alcalen_core_f01_state_f01 WHERE tenant_id = $1 ORDER BY updated_at DESC",
      params: [tenantId],
    });
    const results: WeightedRoutingState[] = [];
    for (const row of this.rows.values()) {
      if (row.tenantId === tenantId) {
        results.push({ ...row });
      }
    }
    return results;
  }

  async insert(state: WeightedRoutingState, poolHostIds: readonly string[]): Promise<WeightedRoutingState> {
    const key = compositeIdKey(state.tenantId, state.id);
    const idemKey = compositeIdemKey(state.tenantId, state.idempotencyKey);
    const existingId = this.idempotencyIndex.get(idemKey);
    if (existingId) {
      const existing = this.rows.get(compositeIdKey(state.tenantId, existingId));
      if (existing) {
        return { ...existing };
      }
    }

    this.sqlLog.push({
      sql: "INSERT INTO alcalen_core_f01_state_f01 (id, tenant_id, idempotency_key, version, status, selected_host_id, sla_deadline_ms, measured_latency_ms, payload_json, audit_checksum, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)",
      params: [
        state.id,
        state.tenantId,
        state.idempotencyKey,
        state.version,
        state.status,
        state.selectedHostId,
        state.slaDeadlineMs,
        state.measuredLatencyMs,
        state.payloadJson,
        state.auditChecksum,
        state.createdAt,
        state.updatedAt,
      ],
    });

    const copy: WeightedRoutingState = { ...state, orderedStageIds: [...state.orderedStageIds] };
    this.rows.set(key, copy);
    this.idempotencyIndex.set(idemKey, state.id);
    this.poolRows.set(key, [...poolHostIds]);
    return { ...copy };
  }

  async updateStatus(params: {
    tenantId: string;
    id: string;
    expectedVersion: number;
    status: WeightedRoutingStatus;
    auditChecksum: string;
    updatedAt: string;
  }): Promise<WeightedRoutingState | null> {
    const key = compositeIdKey(params.tenantId, params.id);
    const current = this.rows.get(key);
    if (!current) {
      return null;
    }
    if (current.version !== params.expectedVersion) {
      throw new OptimisticLockConflictError(params.expectedVersion, current.version);
    }

    const nextVersion = current.version + 1;
    this.sqlLog.push({
      sql: "UPDATE alcalen_core_f01_state_f01 SET status = $1, version = $2, audit_checksum = $3, updated_at = $4 WHERE tenant_id = $5 AND id = $6 AND version = $7",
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

    const updated: WeightedRoutingState = {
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
    const key = compositeIdKey(tenantId, id);
    const current = this.rows.get(key);
    if (!current) {
      return false;
    }
    this.sqlLog.push({
      sql: "DELETE FROM alcalen_core_f01_state_f01 WHERE tenant_id = $1 AND id = $2",
      params: [tenantId, id],
    });
    this.rows.delete(key);
    this.poolRows.delete(key);
    this.idempotencyIndex.delete(compositeIdemKey(tenantId, current.idempotencyKey));
    return true;
  }

  getExecutedSqlLog(): readonly SqlStatement[] {
    return this.sqlLog;
  }
}

export { OptimisticLockConflictError, SqlWeightedRoutingRepository };
export type { SqlStatement, WeightedRoutingRepository };
