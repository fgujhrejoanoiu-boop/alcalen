import { describe, expect, it } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { createDbAlcalenAuthResolver } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateRow,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  createSmsWhatsappReminderPrismaRouteHandlers,
  planReminderDispatch,
  type SmsWhatsappReminderPrismaDeps,
} from "./multi_channel_sms_whatsapp_reminders_prisma_repository";

const SECRET = "alcalen-f65-sms-whatsapp-reminders-secret-2026-prod";

function createRemindersHarness() {
  const rows: AlcalenStateRow[] = [];
  const ledger: AlcalenUsageLedgerRow[] = [];
  const delegate = {
    async create({ data }: { data: Omit<AlcalenStateRow, "deletedAt" | "createdAt" | "updatedAt"> }) {
      const row: AlcalenStateRow = {
        ...data,
        deletedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      rows.push(row);
      return row;
    },
    async upsert({
      where,
      create,
      update,
    }: {
      where: { tenantId_idempotencyKey: { tenantId: string; idempotencyKey: string } };
      create: Omit<AlcalenStateRow, "deletedAt" | "createdAt" | "updatedAt">;
      update: Partial<AlcalenStateRow>;
    }) {
      const idx = rows.findIndex(
        (r) =>
          r.tenantId === where.tenantId_idempotencyKey.tenantId &&
          r.idempotencyKey === where.tenantId_idempotencyKey.idempotencyKey
      );
      if (idx >= 0) {
        const cur = rows[idx];
        rows[idx] = {
          ...cur,
          status: update.status ?? cur.status,
          version: update.version ?? cur.version,
          payloadJson: update.payloadJson ?? cur.payloadJson,
          auditChecksum: update.auditChecksum ?? cur.auditChecksum,
          deletedAt: update.deletedAt !== undefined ? update.deletedAt : cur.deletedAt,
          updatedAt: new Date(),
        };
        return rows[idx];
      }
      const row: AlcalenStateRow = {
        ...create,
        deletedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      rows.push(row);
      return row;
    },
    async findFirst({
      where,
    }: {
      where: { id?: string; tenantId: string; idempotencyKey?: string; deletedAt?: null };
    }) {
      return (
        rows.find(
          (r) =>
            r.tenantId === where.tenantId &&
            (where.id === undefined || r.id === where.id) &&
            (where.idempotencyKey === undefined || r.idempotencyKey === where.idempotencyKey) &&
            (where.deletedAt !== null || r.deletedAt === null)
        ) ?? null
      );
    },
    async findUnique({
      where,
    }: {
      where: { id: string } | { tenantId_idempotencyKey: { tenantId: string; idempotencyKey: string } };
    }) {
      if ("id" in where) {
        return rows.find((r) => r.id === where.id) ?? null;
      }
      return (
        rows.find(
          (r) =>
            r.tenantId === where.tenantId_idempotencyKey.tenantId &&
            r.idempotencyKey === where.tenantId_idempotencyKey.idempotencyKey
        ) ?? null
      );
    },
    async findMany({ where }: { where: { tenantId: string; status?: string; deletedAt?: null } }) {
      return rows.filter(
        (r) =>
          r.tenantId === where.tenantId &&
          (where.status === undefined || r.status === where.status) &&
          (where.deletedAt !== null || r.deletedAt === null)
      );
    },
    async updateMany({
      where,
      data,
    }: {
      where: { id: string; tenantId: string; version?: number; deletedAt?: null };
      data: Partial<AlcalenStateRow>;
    }) {
      let count = 0;
      for (let i = 0; i < rows.length; i += 1) {
        const r = rows[i];
        if (
          r.id === where.id &&
          r.tenantId === where.tenantId &&
          (where.version === undefined || r.version === where.version) &&
          (where.deletedAt !== null || r.deletedAt === null)
        ) {
          rows[i] = {
            ...r,
            status: data.status ?? r.status,
            version: data.version ?? r.version,
            payloadJson: data.payloadJson ?? r.payloadJson,
            auditChecksum: data.auditChecksum ?? r.auditChecksum,
            deletedAt: data.deletedAt !== undefined ? data.deletedAt : r.deletedAt,
            updatedAt: new Date(),
          };
          count += 1;
        }
      }
      return { count };
    },
    async deleteMany({ where }: { where: { id?: string; tenantId: string } }) {
      const before = rows.length;
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        if (rows[i].tenantId === where.tenantId && (where.id === undefined || rows[i].id === where.id)) {
          rows.splice(i, 1);
        }
      }
      return { count: before - rows.length };
    },
  };

  const prisma = {
    alcalenSmsWhatsappReminderF65: delegate,
    alcalenUsageLedger: {
      async create({ data }: { data: Omit<AlcalenUsageLedgerRow, "createdAt"> }) {
        const row: AlcalenUsageLedgerRow = { ...data, createdAt: new Date() };
        ledger.push(row);
        return row;
      },
      async findMany({ where }: { where: { tenantId: string; featureId?: string } }) {
        return ledger.filter(
          (l) =>
            l.tenantId === where.tenantId &&
            (where.featureId === undefined || l.featureId === where.featureId)
        );
      },
    },
    apiKey: { findUnique: async () => null },
    session: { findUnique: async () => null },
    membership: { findFirst: async () => null },
  };

  const resolveAuth = createDbAlcalenAuthResolver({ prisma, signingSecret: SECRET });
  const deps: SmsWhatsappReminderPrismaDeps = { prisma, resolveAuth, signingSecret: SECRET };
  return { handlers: createSmsWhatsappReminderPrismaRouteHandlers(deps), rows, ledger };
}

function bearerHeader(tenantId: string, role: "admin" | "operator" = "admin"): string {
  return `Bearer ${issueAlcalenBearerToken({ sub: "usr_f65", tenantId, roles: [role] }, SECRET)}`;
}

describe("R18-F65 Multi-Channel SMS & WhatsApp Reminders", () => {
  it("plans reminder dispatch with opt-in enforcement, failover channel, SLA check, and zero-PII phone hashing", () => {
    const rawPhone = "+14155550198";
    const blocked = planReminderDispatch({
      tenantId: "tenant_comms_a",
      bookingId: "bk_rem_01",
      channel: "whatsapp",
      recipientPhoneE164: rawPhone,
      templateLocale: "en-US",
      offsetMinutesBefore: 60,
      optInConsentVerified: false,
      quietHoursRespect: true,
      deliveryLatencyMs: 3500,
      signingSecret: SECRET,
    });
    expect(blocked.dispatchAllowed).toBe(false);
    expect(blocked.fallbackChannel).toBe("sms");
    expect(blocked.slaCompliant).toBe(false);
    expect(blocked.recipientPhoneHash).toHaveLength(64);
    expect(blocked.recipientPhoneMasked).toBe("***0198");
    expect(blocked.webhookSignature).toHaveLength(64);

    const allowed = planReminderDispatch({
      tenantId: "tenant_comms_a",
      bookingId: "bk_rem_02",
      channel: "sms",
      recipientPhoneE164: rawPhone,
      templateLocale: "en-US",
      offsetMinutesBefore: 30,
      optInConsentVerified: true,
      quietHoursRespect: true,
      deliveryLatencyMs: 310,
      signingSecret: SECRET,
    });
    expect(allowed.dispatchAllowed).toBe(true);
    expect(allowed.fallbackChannel).toBe("whatsapp");
    expect(allowed.slaCompliant).toBe(true);
  });

  it("supports full authenticated CRUD lifecycle with zero-PII storage, idempotency, and optimistic locking", async () => {
    const { handlers, rows } = createRemindersHarness();
    const auth = bearerHeader("tenant_comms_a");
    const rawPhone = "+447700900123";

    const created = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/multi-channel-sms-whatsapp-reminders", {
        method: "POST",
        headers: {
          authorization: auth,
          "content-type": "application/json",
          "idempotency-key": "f65-rem-001",
        },
        body: JSON.stringify({
          bookingId: "bk_sms_001",
          channel: "dual_failover",
          recipientPhoneE164: rawPhone,
          templateLocale: "en-GB",
          offsetMinutesBefore: 120,
          optInConsentVerified: true,
          quietHoursRespect: true,
          deliveryLatencyMs: 280,
        }),
      })
    );
    expect(created.status).toBe(201);
    expect(created.headers.get("cache-control")).toBe("no-store");
    const createdBody = (await created.json()) as { data: { id: string; payloadJson: string } };
    expect(createdBody.data.payloadJson).not.toContain(rawPhone);
    expect(rows[0].payloadJson).not.toContain(rawPhone);

    const payload = JSON.parse(createdBody.data.payloadJson) as {
      contractVersion: string;
      dispatchAllowed: boolean;
      fallbackChannel: string;
      recipientPhoneHash: string;
      recipientPhoneMasked: string;
      slaCompliant: boolean;
      webhookSignature: string;
    };
    expect(payload.contractVersion).toBe("internal.core.v1");
    expect(payload.dispatchAllowed).toBe(true);
    expect(payload.fallbackChannel).toBe("sms");
    expect(payload.recipientPhoneHash).toHaveLength(64);
    expect(payload.recipientPhoneMasked).toBe("***0123");
    expect(payload.slaCompliant).toBe(true);
    expect(payload.webhookSignature).toHaveLength(64);

    const dedup = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/multi-channel-sms-whatsapp-reminders", {
        method: "POST",
        headers: {
          authorization: auth,
          "content-type": "application/json",
          "idempotency-key": "f65-rem-001",
        },
        body: JSON.stringify({
          bookingId: "bk_sms_001",
          channel: "dual_failover",
          recipientPhoneE164: rawPhone,
          templateLocale: "en-GB",
          offsetMinutesBefore: 120,
          optInConsentVerified: true,
        }),
      })
    );
    expect(dedup.status).toBe(200);

    const list = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/multi-channel-sms-whatsapp-reminders", {
        headers: { authorization: auth },
      })
    );
    expect(list.status).toBe(200);
    const listBody = (await list.json()) as { data: Array<{ id: string }> };
    expect(listBody.data).toHaveLength(1);

    const conflict = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/multi-channel-sms-whatsapp-reminders", {
        method: "PATCH",
        headers: { authorization: auth, "content-type": "application/json" },
        body: JSON.stringify({ id: createdBody.data.id, expectedVersion: 4, status: "DELIVERED" }),
      })
    );
    expect(conflict.status).toBe(409);

    const patched = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/multi-channel-sms-whatsapp-reminders", {
        method: "PATCH",
        headers: { authorization: auth, "content-type": "application/json" },
        body: JSON.stringify({
          id: createdBody.data.id,
          expectedVersion: 1,
          status: "DELIVERED",
          optInConsentVerified: true,
        }),
      })
    );
    expect(patched.status).toBe(200);

    const deleted = await handlers.DELETE(
      new Request(
        `https://alcalen.test/api/v2/alcalen/multi-channel-sms-whatsapp-reminders?id=${createdBody.data.id}`,
        {
          method: "DELETE",
          headers: { authorization: auth },
        }
      )
    );
    expect(deleted.status).toBe(200);
  });

  it("enforces opt-in blocking, 401 unauth, 403 cross-tenant isolation, and 400 Kahn DAG cycle guard", async () => {
    const { handlers } = createRemindersHarness();
    const auth = bearerHeader("tenant_comms_a");

    const optedOut = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/multi-channel-sms-whatsapp-reminders", {
        method: "POST",
        headers: {
          authorization: auth,
          "content-type": "application/json",
          "idempotency-key": "f65-optout-001",
        },
        body: JSON.stringify({
          bookingId: "bk_optout_01",
          channel: "whatsapp",
          recipientPhoneE164: "+14155550142",
          optInConsentVerified: false,
        }),
      })
    );
    expect(optedOut.status).toBe(201);
    const optedOutBody = (await optedOut.json()) as { data: { payloadJson: string } };
    expect(optedOutBody.data.payloadJson).not.toContain("+14155550142");
    const optedOutPayload = JSON.parse(optedOutBody.data.payloadJson) as { dispatchAllowed: boolean };
    expect(optedOutPayload.dispatchAllowed).toBe(false);

    const unauth = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/multi-channel-sms-whatsapp-reminders")
    );
    expect(unauth.status).toBe(401);

    const crossTenant = await handlers.GET(
      new Request(
        "https://alcalen.test/api/v2/alcalen/multi-channel-sms-whatsapp-reminders?tenantId=tenant_other",
        {
          headers: { authorization: auth },
        }
      )
    );
    expect(crossTenant.status).toBe(403);

    const cycle = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/multi-channel-sms-whatsapp-reminders", {
        method: "POST",
        headers: {
          authorization: auth,
          "content-type": "application/json",
          "idempotency-key": "f65-cycle-001",
        },
        body: JSON.stringify({
          bookingId: "bk_cycle_01",
          channel: "sms",
          recipientPhoneE164: "+14155550155",
          optInConsentVerified: true,
          dispatchNodes: ["sms", "whatsapp"],
          dispatchEdges: [
            { from: "sms", to: "whatsapp" },
            { from: "whatsapp", to: "sms" },
          ],
        }),
      })
    );
    expect(cycle.status).toBe(400);
  });
});
