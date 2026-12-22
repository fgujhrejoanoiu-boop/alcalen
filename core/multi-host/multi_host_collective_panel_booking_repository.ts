import { randomUUID } from "node:crypto";
import type {
  MultiHostPanelPayload,
  MultiHostPanelState,
  PanelHostInput,
} from "./multi_host_collective_panel_booking_schema";

interface ParameterizedSqlQuery {
  text: string;
  values: readonly unknown[];
}

interface SqlQueryExecutor {
  query<TRow = Record<string, unknown>>(
    text: string,
    values?: readonly unknown[]
  ): Promise<{ rows: TRow[]; rowCount: number }>;
}

interface PanelHostRow {
  id: string;
  stateId: string;
  tenantId: string;
  hostId: string;
  displayName: string;
  hostRole: PanelHostInput["role"];
  isRequired: boolean;
  timezone: string;
  vectorClockTick: number;
  lastSyncedAt: string;
  createdAt: string;
  updatedAt: string;
}

interface StateRowRecord {
  id: string;
  tenant_id: string;
  idempotency_key: string;
  version: number;
  lamport_clock: number;
  status: MultiHostPanelState["status"];
  payload_json: string | MultiHostPanelPayload;
  audit_checksum: string;
  created_at: string;
  updated_at: string;
}

class OptimisticLockConflictError extends Error {
  readonly code = "OPTIMISTIC_LOCK_CONFLICT";
  readonly stateId: string;
  readonly tenantId: string;
  readonly expectedVersion: number;
  readonly actualVersion: number;

  constructor(tenantId: string, stateId: string, expectedVersion: number, actualVersion: number) {
    super(
      `Optimistic lock conflict for panel ${stateId}: expected version ${expectedVersion}, found ${actualVersion}`
    );
    this.name = "OptimisticLockConflictError";
    this.tenantId = tenantId;
    this.stateId = stateId;
    this.expectedVersion = expectedVersion;
    this.actualVersion = actualVersion;
  }
}

interface MultiHostPanelRepository {
  findById(tenantId: string, id: string): Promise<MultiHostPanelState | null>;
  findByIdempotencyKey(tenantId: string, idempotencyKey: string): Promise<MultiHostPanelState | null>;
  listByTenant(tenantId: string, limit?: number): Promise<MultiHostPanelState[]>;
  createWithIdempotency(
    state: MultiHostPanelState
  ): Promise<{ state: MultiHostPanelState; created: boolean }>;
  updateOptimistic(state: MultiHostPanelState, expectedVersion: number): Promise<MultiHostPanelState>;
  deleteCascade(tenantId: string, id: string): Promise<boolean>;
  listPanelHosts(tenantId: string, stateId: string): Promise<PanelHostRow[]>;
}

function buildInsertStateSql(state: MultiHostPanelState): ParameterizedSqlQuery {
  return {
    text: [
      "INSERT INTO alcalen_core_f03_state_f03",
      "(id, tenant_id, idempotency_key, version, lamport_clock, status, payload_json, audit_checksum, created_at, updated_at)",
      "VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9::timestamptz, $10::timestamptz)",
      "ON CONFLICT (tenant_id, idempotency_key) DO NOTHING",
      "RETURNING id, tenant_id, idempotency_key, version, lamport_clock, status, payload_json, audit_checksum, created_at, updated_at",
    ].join(" "),
    values: [
      state.id,
      state.tenantId,
      state.idempotencyKey,
      state.version,
      state.lamportClock,
      state.status,
      JSON.stringify(state.payload),
      state.auditChecksum,
      state.createdAt,
      state.updatedAt,
    ],
  };
}

function buildUpdateStateOptimisticSql(
  state: MultiHostPanelState,
  expectedVersion: number
): ParameterizedSqlQuery {
  return {
    text: [
      "UPDATE alcalen_core_f03_state_f03",
      "SET version = $1, lamport_clock = $2, status = $3, payload_json = $4::jsonb, audit_checksum = $5, updated_at = $6::timestamptz",
      "WHERE tenant_id = $7 AND id = $8 AND version = $9",
      "RETURNING id, tenant_id, idempotency_key, version, lamport_clock, status, payload_json, audit_checksum, created_at, updated_at",
    ].join(" "),
    values: [
      state.version,
      state.lamportClock,
      state.status,
      JSON.stringify(state.payload),
      state.auditChecksum,
      state.updatedAt,
      state.tenantId,
      state.id,
      expectedVersion,
    ],
  };
}

function buildSelectByIdSql(tenantId: string, id: string): ParameterizedSqlQuery {
  return {
    text: [
      "SELECT id, tenant_id, idempotency_key, version, lamport_clock, status, payload_json, audit_checksum, created_at, updated_at",
      "FROM alcalen_core_f03_state_f03",
      "WHERE tenant_id = $1 AND id = $2",
    ].join(" "),
    values: [tenantId, id],
  };
}

function buildSelectByIdempotencyKeySql(tenantId: string, idempotencyKey: string): ParameterizedSqlQuery {
  return {
    text: [
      "SELECT id, tenant_id, idempotency_key, version, lamport_clock, status, payload_json, audit_checksum, created_at, updated_at",
      "FROM alcalen_core_f03_state_f03",
      "WHERE tenant_id = $1 AND idempotency_key = $2",
    ].join(" "),
    values: [tenantId, idempotencyKey],
  };
}

function buildListByTenantSql(tenantId: string, limit: number): ParameterizedSqlQuery {
  return {
    text: [
      "SELECT id, tenant_id, idempotency_key, version, lamport_clock, status, payload_json, audit_checksum, created_at, updated_at",
      "FROM alcalen_core_f03_state_f03",
      "WHERE tenant_id = $1",
      "ORDER BY updated_at DESC",
      "LIMIT $2",
    ].join(" "),
    values: [tenantId, limit],
  };
}

function buildDeleteCascadeSql(tenantId: string, id: string): ParameterizedSqlQuery {
  return {
    text: "DELETE FROM alcalen_core_f03_state_f03 WHERE tenant_id = $1 AND id = $2",
    values: [tenantId, id],
  };
}

function buildDeleteHostsForStateSql(tenantId: string, stateId: string): ParameterizedSqlQuery {
  return {
    text: "DELETE FROM alcalen_core_f03_panel_hosts WHERE tenant_id = $1 AND state_id = $2",
    values: [tenantId, stateId],
  };
}

function buildInsertPanelHostSql(row: PanelHostRow): ParameterizedSqlQuery {
  return {
    text: [
      "INSERT INTO alcalen_core_f03_panel_hosts",
      "(id, state_id, tenant_id, host_id, display_name, host_role, is_required, timezone, vector_clock_tick, last_synced_at, created_at, updated_at)",
      "VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::timestamptz, $11::timestamptz, $12::timestamptz)",
    ].join(" "),
    values: [
      row.id,
      row.stateId,
      row.tenantId,
      row.hostId,
      row.displayName,
      row.hostRole,
      row.isRequired,
      row.timezone,
      row.vectorClockTick,
      row.lastSyncedAt,
      row.createdAt,
      row.updatedAt,
    ],
  };
}

function buildSelectHostsForStateSql(tenantId: string, stateId: string): ParameterizedSqlQuery {
  return {
    text: [
      "SELECT id, state_id, tenant_id, host_id, display_name, host_role, is_required, timezone, vector_clock_tick, last_synced_at, created_at, updated_at",
      "FROM alcalen_core_f03_panel_hosts",
      "WHERE tenant_id = $1 AND state_id = $2",
      "ORDER BY host_id ASC",
    ].join(" "),
    values: [tenantId, stateId],
  };
}

function cloneState(state: MultiHostPanelState): MultiHostPanelState {
  return structuredClone(state);
}

function buildHostRowsFromState(state: MultiHostPanelState): PanelHostRow[] {
  return state.payload.hosts.map((host) => ({
    id: randomUUID(),
    stateId: state.id,
    tenantId: state.tenantId,
    hostId: host.hostId,
    displayName: host.displayName,
    hostRole: host.role,
    isRequired: host.required,
    timezone: host.timezone,
    vectorClockTick: state.payload.vectorClock[host.hostId] ?? state.lamportClock,
    lastSyncedAt: state.updatedAt,
    createdAt: state.createdAt,
    updatedAt: state.updatedAt,
  }));
}

function mapRowToState(row: StateRowRecord): MultiHostPanelState {
  const payload: MultiHostPanelPayload =
    typeof row.payload_json === "string"
      ? (JSON.parse(row.payload_json) as MultiHostPanelPayload)
      : row.payload_json;
  return {
    id: row.id,
    tenantId: row.tenant_id,
    idempotencyKey: row.idempotency_key,
    version: Number(row.version),
    lamportClock: Number(row.lamport_clock),
    status: row.status,
    payload,
    auditChecksum: row.audit_checksum,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

class SqlMultiHostPanelRepository implements MultiHostPanelRepository {
  private readonly executor?: SqlQueryExecutor;
  private readonly stateByTenantAndId = new Map<string, MultiHostPanelState>();
  private readonly idByTenantAndIdempotency = new Map<string, string>();
  private readonly hostsByTenantAndState = new Map<string, PanelHostRow[]>();
  private readonly executedQueries: ParameterizedSqlQuery[] = [];

  constructor(executor?: SqlQueryExecutor) {
    this.executor = executor;
  }

  private compositeKey(tenantId: string, keyPart: string): string {
    return `${tenantId}::${keyPart}`;
  }

  private recordQuery(query: ParameterizedSqlQuery): void {
    this.executedQueries.push(query);
  }

  getExecutedQueries(): readonly ParameterizedSqlQuery[] {
    return this.executedQueries;
  }

  async findById(tenantId: string, id: string): Promise<MultiHostPanelState | null> {
    const query = buildSelectByIdSql(tenantId, id);
    this.recordQuery(query);
    if (this.executor) {
      const result = await this.executor.query<StateRowRecord>(query.text, query.values);
      const first = result.rows[0];
      return first ? mapRowToState(first) : null;
    }
    const found = this.stateByTenantAndId.get(this.compositeKey(tenantId, id));
    return found ? cloneState(found) : null;
  }

  async findByIdempotencyKey(tenantId: string, idempotencyKey: string): Promise<MultiHostPanelState | null> {
    const query = buildSelectByIdempotencyKeySql(tenantId, idempotencyKey);
    this.recordQuery(query);
    if (this.executor) {
      const result = await this.executor.query<StateRowRecord>(query.text, query.values);
      const first = result.rows[0];
      return first ? mapRowToState(first) : null;
    }
    const stateId = this.idByTenantAndIdempotency.get(this.compositeKey(tenantId, idempotencyKey));
    if (!stateId) {
      return null;
    }
    const found = this.stateByTenantAndId.get(this.compositeKey(tenantId, stateId));
    return found ? cloneState(found) : null;
  }

  async listByTenant(tenantId: string, limit = 50): Promise<MultiHostPanelState[]> {
    const boundedLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    const query = buildListByTenantSql(tenantId, boundedLimit);
    this.recordQuery(query);
    if (this.executor) {
      const result = await this.executor.query<StateRowRecord>(query.text, query.values);
      return result.rows.map(mapRowToState);
    }
    const items: MultiHostPanelState[] = [];
    for (const state of this.stateByTenantAndId.values()) {
      if (state.tenantId === tenantId) {
        items.push(cloneState(state));
      }
    }
    items.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
    return items.slice(0, boundedLimit);
  }

  async createWithIdempotency(
    state: MultiHostPanelState
  ): Promise<{ state: MultiHostPanelState; created: boolean }> {
    const insertSql = buildInsertStateSql(state);
    this.recordQuery(insertSql);
    const hostRows = buildHostRowsFromState(state);

    if (this.executor) {
      const inserted = await this.executor.query<StateRowRecord>(insertSql.text, insertSql.values);
      if (inserted.rows.length > 0 && inserted.rows[0]) {
        for (const hostRow of hostRows) {
          const hostSql = buildInsertPanelHostSql(hostRow);
          this.recordQuery(hostSql);
          await this.executor.query(hostSql.text, hostSql.values);
        }
        return { state: mapRowToState(inserted.rows[0]), created: true };
      }
      const existing = await this.findByIdempotencyKey(state.tenantId, state.idempotencyKey);
      if (!existing) {
        throw new Error("Idempotency conflict occurred without a retrievable existing state");
      }
      return { state: existing, created: false };
    }

    const idemKey = this.compositeKey(state.tenantId, state.idempotencyKey);
    const existingId = this.idByTenantAndIdempotency.get(idemKey);
    if (existingId) {
      const existingState = this.stateByTenantAndId.get(this.compositeKey(state.tenantId, existingId));
      if (existingState) {
        return { state: cloneState(existingState), created: false };
      }
    }

    const stateKey = this.compositeKey(state.tenantId, state.id);
    const stored = cloneState(state);
    this.stateByTenantAndId.set(stateKey, stored);
    this.idByTenantAndIdempotency.set(idemKey, stored.id);
    this.hostsByTenantAndState.set(stateKey, hostRows);
    for (const hostRow of hostRows) {
      this.recordQuery(buildInsertPanelHostSql(hostRow));
    }
    return { state: cloneState(stored), created: true };
  }

  async updateOptimistic(state: MultiHostPanelState, expectedVersion: number): Promise<MultiHostPanelState> {
    const updateSql = buildUpdateStateOptimisticSql(state, expectedVersion);
    this.recordQuery(updateSql);
    const hostRows = buildHostRowsFromState(state);

    if (this.executor) {
      const updated = await this.executor.query<StateRowRecord>(updateSql.text, updateSql.values);
      if (updated.rows.length === 0 || !updated.rows[0]) {
        const current = await this.findById(state.tenantId, state.id);
        if (!current) {
          throw new Error(`Panel state ${state.id} not found for tenant ${state.tenantId}`);
        }
        throw new OptimisticLockConflictError(state.tenantId, state.id, expectedVersion, current.version);
      }
      const deleteHostsSql = buildDeleteHostsForStateSql(state.tenantId, state.id);
      this.recordQuery(deleteHostsSql);
      await this.executor.query(deleteHostsSql.text, deleteHostsSql.values);
      for (const hostRow of hostRows) {
        const hostSql = buildInsertPanelHostSql(hostRow);
        this.recordQuery(hostSql);
        await this.executor.query(hostSql.text, hostSql.values);
      }
      return mapRowToState(updated.rows[0]);
    }

    const stateKey = this.compositeKey(state.tenantId, state.id);
    const current = this.stateByTenantAndId.get(stateKey);
    if (!current) {
      throw new Error(`Panel state ${state.id} not found for tenant ${state.tenantId}`);
    }
    if (current.version !== expectedVersion) {
      throw new OptimisticLockConflictError(state.tenantId, state.id, expectedVersion, current.version);
    }

    const stored = cloneState(state);
    this.stateByTenantAndId.set(stateKey, stored);
    this.hostsByTenantAndState.set(stateKey, hostRows);
    this.recordQuery(buildDeleteHostsForStateSql(state.tenantId, state.id));
    for (const hostRow of hostRows) {
      this.recordQuery(buildInsertPanelHostSql(hostRow));
    }
    return cloneState(stored);
  }

  async deleteCascade(tenantId: string, id: string): Promise<boolean> {
    const deleteSql = buildDeleteCascadeSql(tenantId, id);
    this.recordQuery(deleteSql);
    if (this.executor) {
      const result = await this.executor.query(deleteSql.text, deleteSql.values);
      return result.rowCount > 0;
    }

    const stateKey = this.compositeKey(tenantId, id);
    const existing = this.stateByTenantAndId.get(stateKey);
    if (!existing) {
      return false;
    }
    this.stateByTenantAndId.delete(stateKey);
    this.hostsByTenantAndState.delete(stateKey);
    this.idByTenantAndIdempotency.delete(this.compositeKey(tenantId, existing.idempotencyKey));
    return true;
  }

  async listPanelHosts(tenantId: string, stateId: string): Promise<PanelHostRow[]> {
    const query = buildSelectHostsForStateSql(tenantId, stateId);
    this.recordQuery(query);
    if (this.executor) {
      const result = await this.executor.query<Record<string, unknown>>(query.text, query.values);
      return result.rows.map((row) => ({
        id: String(row.id),
        stateId: String(row.state_id),
        tenantId: String(row.tenant_id),
        hostId: String(row.host_id),
        displayName: String(row.display_name),
        hostRole: row.host_role as PanelHostInput["role"],
        isRequired: Boolean(row.is_required),
        timezone: String(row.timezone),
        vectorClockTick: Number(row.vector_clock_tick),
        lastSyncedAt: String(row.last_synced_at),
        createdAt: String(row.created_at),
        updatedAt: String(row.updated_at),
      }));
    }
    const rows = this.hostsByTenantAndState.get(this.compositeKey(tenantId, stateId)) ?? [];
    return structuredClone(rows);
  }
}

export {
  OptimisticLockConflictError,
  SqlMultiHostPanelRepository,
  buildDeleteCascadeSql,
  buildDeleteHostsForStateSql,
  buildInsertPanelHostSql,
  buildInsertStateSql,
  buildListByTenantSql,
  buildSelectByIdSql,
  buildSelectByIdempotencyKeySql,
  buildSelectHostsForStateSql,
  buildUpdateStateOptimisticSql,
};

export type { MultiHostPanelRepository, PanelHostRow, ParameterizedSqlQuery, SqlQueryExecutor };
