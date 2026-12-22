import type {
  PaymentGatedPayload,
  PaymentGatedState,
  PaymentGatedStatus,
  PaymentLedgerEntry,
} from "./payment_gated_consultations_no_show_schema";

interface SqlQueryResult<TRow> {
  readonly rows: readonly TRow[];
  readonly rowCount: number;
}

interface SqlQueryExecutor {
  query<TRow>(sql: string, params: readonly unknown[]): Promise<SqlQueryResult<TRow>>;
}

interface DbStateRow {
  readonly id: string;
  readonly tenant_id: string;
  readonly idempotency_key: string;
  readonly version: number;
  readonly status: PaymentGatedStatus;
  readonly risk_score: number | string;
  readonly hold_amount_cents: number;
  readonly currency: string;
  readonly payload_json: PaymentGatedPayload;
  readonly audit_checksum: string;
  readonly created_at: string | Date;
  readonly updated_at: string | Date;
}

interface DbLedgerRow {
  readonly ledger_id: string;
  readonly state_id: string;
  readonly tenant_id: string;
  readonly event_type: PaymentLedgerEntry["eventType"];
  readonly amount_cents: number;
  readonly platform_fee_cents: number;
  readonly currency: string;
  readonly external_reference: string | null;
  readonly metadata_json: Record<string, unknown>;
  readonly entry_checksum: string;
  readonly created_at: string | Date;
}

class OptimisticLockConflictError extends Error {
  readonly stateId: string;
  readonly expectedVersion: number;
  readonly actualVersion: number | null;

  constructor(stateId: string, expectedVersion: number, actualVersion: number | null) {
    super(
      `Optimistic lock conflict for state ${stateId}: expected version ${expectedVersion}, actual ${actualVersion ?? "missing"}`
    );
    this.name = "OptimisticLockConflictError";
    this.stateId = stateId;
    this.expectedVersion = expectedVersion;
    this.actualVersion = actualVersion;
  }
}

class TenantIsolationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TenantIsolationError";
  }
}

interface PaymentGatedRepository {
  findById(tenantId: string, id: string): Promise<PaymentGatedState | null>;
  findByIdempotencyKey(tenantId: string, idempotencyKey: string): Promise<PaymentGatedState | null>;
  listByTenant(tenantId: string, limit?: number): Promise<readonly PaymentGatedState[]>;
  createWithLedger(state: PaymentGatedState, ledgerEntry: PaymentLedgerEntry): Promise<PaymentGatedState>;
  updateWithOptimisticLock(
    tenantId: string,
    id: string,
    expectedVersion: number,
    nextState: PaymentGatedState,
    ledgerEntry: PaymentLedgerEntry
  ): Promise<PaymentGatedState>;
  appendLedgerEntry(entry: PaymentLedgerEntry): Promise<PaymentLedgerEntry>;
  listLedgerEntries(tenantId: string, stateId: string): Promise<readonly PaymentLedgerEntry[]>;
  deleteById(tenantId: string, id: string): Promise<boolean>;
}

function toIsoString(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : value;
}

function mapStateRow(row: DbStateRow): PaymentGatedState {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    idempotencyKey: row.idempotency_key,
    version: row.version,
    status: row.status,
    riskScore: typeof row.risk_score === "string" ? Number.parseFloat(row.risk_score) : row.risk_score,
    holdAmountCents: row.hold_amount_cents,
    currency: row.currency,
    payloadJson: row.payload_json,
    auditChecksum: row.audit_checksum,
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
  };
}

function mapLedgerRow(row: DbLedgerRow): PaymentLedgerEntry {
  return {
    ledgerId: row.ledger_id,
    stateId: row.state_id,
    tenantId: row.tenant_id,
    eventType: row.event_type,
    amountCents: row.amount_cents,
    platformFeeCents: row.platform_fee_cents,
    currency: row.currency,
    externalReference: row.external_reference,
    metadataJson: row.metadata_json,
    entryChecksum: row.entry_checksum,
    createdAt: toIsoString(row.created_at),
  };
}

function compositeIdKey(tenantId: string, id: string): string {
  return `${tenantId}::${id}`;
}

function compositeIdempotencyKey(tenantId: string, idempotencyKey: string): string {
  return `${tenantId}::idem::${idempotencyKey}`;
}

function cloneState(state: PaymentGatedState): PaymentGatedState {
  return structuredClone(state);
}

function cloneLedger(entry: PaymentLedgerEntry): PaymentLedgerEntry {
  return structuredClone(entry);
}

class SqlPaymentGatedRepository implements PaymentGatedRepository {
  private readonly executor: SqlQueryExecutor | null;
  private readonly statesByCompositeId = new Map<string, PaymentGatedState>();
  private readonly stateIdByIdempotency = new Map<string, string>();
  private readonly ledgerByCompositeStateId = new Map<string, PaymentLedgerEntry[]>();

  constructor(executor?: SqlQueryExecutor) {
    this.executor = executor ?? null;
  }

  async findById(tenantId: string, id: string): Promise<PaymentGatedState | null> {
    if (this.executor) {
      const result = await this.executor.query<DbStateRow>(
        `SELECT id, tenant_id, idempotency_key, version, status, risk_score,
                hold_amount_cents, currency, payload_json, audit_checksum,
                created_at, updated_at
           FROM alcalen_core_f04_state_f04
          WHERE tenant_id = $1 AND id = $2
          LIMIT 1`,
        [tenantId, id]
      );
      const row = result.rows[0];
      return row ? mapStateRow(row) : null;
    }

    const found = this.statesByCompositeId.get(compositeIdKey(tenantId, id));
    return found ? cloneState(found) : null;
  }

  async findByIdempotencyKey(tenantId: string, idempotencyKey: string): Promise<PaymentGatedState | null> {
    if (this.executor) {
      const result = await this.executor.query<DbStateRow>(
        `SELECT id, tenant_id, idempotency_key, version, status, risk_score,
                hold_amount_cents, currency, payload_json, audit_checksum,
                created_at, updated_at
           FROM alcalen_core_f04_state_f04
          WHERE tenant_id = $1 AND idempotency_key = $2
          LIMIT 1`,
        [tenantId, idempotencyKey]
      );
      const row = result.rows[0];
      return row ? mapStateRow(row) : null;
    }

    const stateId = this.stateIdByIdempotency.get(compositeIdempotencyKey(tenantId, idempotencyKey));
    if (!stateId) {
      return null;
    }
    const found = this.statesByCompositeId.get(compositeIdKey(tenantId, stateId));
    return found ? cloneState(found) : null;
  }

  async listByTenant(tenantId: string, limit = 50): Promise<readonly PaymentGatedState[]> {
    const safeLimit = Math.max(1, Math.min(200, Math.trunc(limit)));

    if (this.executor) {
      const result = await this.executor.query<DbStateRow>(
        `SELECT id, tenant_id, idempotency_key, version, status, risk_score,
                hold_amount_cents, currency, payload_json, audit_checksum,
                created_at, updated_at
           FROM alcalen_core_f04_state_f04
          WHERE tenant_id = $1
          ORDER BY updated_at DESC
          LIMIT $2`,
        [tenantId, safeLimit]
      );
      return result.rows.map(mapStateRow);
    }

    const results: PaymentGatedState[] = [];
    for (const state of this.statesByCompositeId.values()) {
      if (state.tenantId === tenantId) {
        results.push(cloneState(state));
      }
    }
    results.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return results.slice(0, safeLimit);
  }

  async createWithLedger(
    state: PaymentGatedState,
    ledgerEntry: PaymentLedgerEntry
  ): Promise<PaymentGatedState> {
    if (state.tenantId !== ledgerEntry.tenantId || state.id !== ledgerEntry.stateId) {
      throw new TenantIsolationError("Ledger entry tenantId and stateId must match state tenantId and id");
    }

    if (this.executor) {
      await this.executor.query<DbStateRow>(
        `INSERT INTO alcalen_core_f04_state_f04 (
           id, tenant_id, idempotency_key, version, status, risk_score,
           hold_amount_cents, currency, payload_json, audit_checksum,
           created_at, updated_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12)`,
        [
          state.id,
          state.tenantId,
          state.idempotencyKey,
          state.version,
          state.status,
          state.riskScore,
          state.holdAmountCents,
          state.currency,
          JSON.stringify(state.payloadJson),
          state.auditChecksum,
          state.createdAt,
          state.updatedAt,
        ]
      );

      await this.appendLedgerEntry(ledgerEntry);
      return cloneState(state);
    }

    const idemKey = compositeIdempotencyKey(state.tenantId, state.idempotencyKey);
    const existingId = this.stateIdByIdempotency.get(idemKey);
    if (existingId) {
      const existing = this.statesByCompositeId.get(compositeIdKey(state.tenantId, existingId));
      if (existing) {
        return cloneState(existing);
      }
    }

    const key = compositeIdKey(state.tenantId, state.id);
    this.statesByCompositeId.set(key, cloneState(state));
    this.stateIdByIdempotency.set(idemKey, state.id);
    this.ledgerByCompositeStateId.set(key, [cloneLedger(ledgerEntry)]);
    return cloneState(state);
  }

  async updateWithOptimisticLock(
    tenantId: string,
    id: string,
    expectedVersion: number,
    nextState: PaymentGatedState,
    ledgerEntry: PaymentLedgerEntry
  ): Promise<PaymentGatedState> {
    if (nextState.tenantId !== tenantId || nextState.id !== id) {
      throw new TenantIsolationError("Cannot mutate state across tenant boundaries");
    }
    if (ledgerEntry.tenantId !== tenantId || ledgerEntry.stateId !== id) {
      throw new TenantIsolationError("Cannot append ledger entry across tenant boundaries");
    }

    if (this.executor) {
      const result = await this.executor.query<DbStateRow>(
        `UPDATE alcalen_core_f04_state_f04
            SET version = $4,
                status = $5,
                risk_score = $6,
                hold_amount_cents = $7,
                currency = $8,
                payload_json = $9::jsonb,
                audit_checksum = $10,
                updated_at = $11
          WHERE tenant_id = $1
            AND id = $2
            AND version = $3
        RETURNING id, tenant_id, idempotency_key, version, status, risk_score,
                  hold_amount_cents, currency, payload_json, audit_checksum,
                  created_at, updated_at`,
        [
          tenantId,
          id,
          expectedVersion,
          nextState.version,
          nextState.status,
          nextState.riskScore,
          nextState.holdAmountCents,
          nextState.currency,
          JSON.stringify(nextState.payloadJson),
          nextState.auditChecksum,
          nextState.updatedAt,
        ]
      );

      const updatedRow = result.rows[0];
      if (!updatedRow) {
        const current = await this.findById(tenantId, id);
        throw new OptimisticLockConflictError(id, expectedVersion, current?.version ?? null);
      }

      await this.appendLedgerEntry(ledgerEntry);
      return mapStateRow(updatedRow);
    }

    const key = compositeIdKey(tenantId, id);
    const current = this.statesByCompositeId.get(key);
    if (!current || current.version !== expectedVersion) {
      throw new OptimisticLockConflictError(id, expectedVersion, current?.version ?? null);
    }

    this.statesByCompositeId.set(key, cloneState(nextState));
    const ledgerList = this.ledgerByCompositeStateId.get(key) ?? [];
    ledgerList.push(cloneLedger(ledgerEntry));
    this.ledgerByCompositeStateId.set(key, ledgerList);
    return cloneState(nextState);
  }

  async appendLedgerEntry(entry: PaymentLedgerEntry): Promise<PaymentLedgerEntry> {
    if (this.executor) {
      await this.executor.query<DbLedgerRow>(
        `INSERT INTO alcalen_core_f04_payment_ledger (
           ledger_id, state_id, tenant_id, event_type, amount_cents,
           platform_fee_cents, currency, external_reference, metadata_json,
           entry_checksum, created_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11)`,
        [
          entry.ledgerId,
          entry.stateId,
          entry.tenantId,
          entry.eventType,
          entry.amountCents,
          entry.platformFeeCents,
          entry.currency,
          entry.externalReference,
          JSON.stringify(entry.metadataJson),
          entry.entryChecksum,
          entry.createdAt,
        ]
      );
      return cloneLedger(entry);
    }

    const key = compositeIdKey(entry.tenantId, entry.stateId);
    if (!this.statesByCompositeId.has(key)) {
      throw new TenantIsolationError(
        `Cannot append ledger entry for unknown state ${entry.stateId} in tenant ${entry.tenantId}`
      );
    }
    const ledgerList = this.ledgerByCompositeStateId.get(key) ?? [];
    ledgerList.push(cloneLedger(entry));
    this.ledgerByCompositeStateId.set(key, ledgerList);
    return cloneLedger(entry);
  }

  async listLedgerEntries(tenantId: string, stateId: string): Promise<readonly PaymentLedgerEntry[]> {
    if (this.executor) {
      const result = await this.executor.query<DbLedgerRow>(
        `SELECT ledger_id, state_id, tenant_id, event_type, amount_cents,
                platform_fee_cents, currency, external_reference, metadata_json,
                entry_checksum, created_at
           FROM alcalen_core_f04_payment_ledger
          WHERE tenant_id = $1 AND state_id = $2
          ORDER BY created_at ASC`,
        [tenantId, stateId]
      );
      return result.rows.map(mapLedgerRow);
    }

    const key = compositeIdKey(tenantId, stateId);
    const entries = this.ledgerByCompositeStateId.get(key) ?? [];
    return entries.map(cloneLedger);
  }

  async deleteById(tenantId: string, id: string): Promise<boolean> {
    if (this.executor) {
      const result = await this.executor.query<{ id: string }>(
        `DELETE FROM alcalen_core_f04_state_f04
          WHERE tenant_id = $1 AND id = $2
        RETURNING id`,
        [tenantId, id]
      );
      return result.rowCount > 0;
    }

    const key = compositeIdKey(tenantId, id);
    const existing = this.statesByCompositeId.get(key);
    if (!existing) {
      return false;
    }

    this.statesByCompositeId.delete(key);
    this.stateIdByIdempotency.delete(compositeIdempotencyKey(tenantId, existing.idempotencyKey));
    this.ledgerByCompositeStateId.delete(key);
    return true;
  }
}

export { OptimisticLockConflictError, SqlPaymentGatedRepository, TenantIsolationError };
export type { PaymentGatedRepository, SqlQueryExecutor, SqlQueryResult };
