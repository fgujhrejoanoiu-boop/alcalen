import type {
  AlcalenStateModelDelegate,
  AlcalenUsageLedgerDelegate,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import { computeAuditChecksum } from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import {
  AlcalenDomainInvariantError,
  PrismaAlcalenStateRepository,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

// Keep the idempotency receipt and version history without retaining the deleted resource.
class ErasingStateRepository extends PrismaAlcalenStateRepository {
  constructor(
    feature: string,
    private readonly records: AlcalenStateModelDelegate,
    ledger: AlcalenUsageLedgerDelegate
  ) {
    super(feature, records, ledger);
  }
  override async softDelete(tenantId: string, id: string, expectedVersion?: number) {
    const existing = await this.findActiveById(tenantId, id);
    if (!existing) return false;
    if (expectedVersion !== undefined && expectedVersion !== existing.version)
      throw new AlcalenDomainInvariantError(409, "VERSION_CONFLICT", "Record changed before removal");
    const update = {
      status: "DELETED",
      version: existing.version + 1,
      payloadJson: JSON.stringify({ purged: true }),
    };
    const auditChecksum = computeAuditChecksum({
      featureId: this.featureId,
      tenantId,
      idempotencyKey: existing.idempotencyKey,
      ...update,
    });
    const { count } = await this.records.updateMany({
      where: { tenantId, id, version: existing.version, deletedAt: null },
      data: { ...update, auditChecksum, deletedAt: new Date() },
    });
    if (count !== 1)
      throw new AlcalenDomainInvariantError(409, "VERSION_CONFLICT", "Record changed before removal");
    return true;
  }
}
export { ErasingStateRepository };
