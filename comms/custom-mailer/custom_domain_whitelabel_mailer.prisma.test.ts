import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { createDbAlcalenAuthResolver } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateModelDelegate,
  AlcalenStateRow,
  AlcalenUsageLedgerDelegate,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import { createCustomDomainMailerPrismaRouteHandlers } from "./custom_domain_whitelabel_mailer_prisma_repository";

const SIGNING_SECRET = "alcalen_f70_test_secret_32_bytes_minimum_length";

function createTestDeps() {
  const rows = new Map<string, AlcalenStateRow>();
  const ledger: AlcalenUsageLedgerRow[] = [];

  const delegate: AlcalenStateModelDelegate = {
    async findUnique({ where }) {
      if ("id" in where) return rows.get(where.id) ?? null;
      if ("tenantId_idempotencyKey" in where) {
        const { tenantId, idempotencyKey } = where.tenantId_idempotencyKey;
        for (const r of rows.values()) {
          if (r.tenantId === tenantId && r.idempotencyKey === idempotencyKey) return r;
        }
      }
      return null;
    },
    async findFirst({ where }) {
      for (const r of rows.values()) {
        if (
          (where.id === undefined || r.id === where.id) &&
          (where.tenantId === undefined || r.tenantId === where.tenantId) &&
          (where.deletedAt === undefined || r.deletedAt === where.deletedAt)
        ) {
          return r;
        }
      }
      return null;
    },
    async findMany({ where }) {
      return [...rows.values()].filter(
        (r) =>
          r.tenantId === where.tenantId &&
          (where.status === undefined || r.status === where.status) &&
          (where.deletedAt === undefined || r.deletedAt === where.deletedAt)
      );
    },
    async create({ data }) {
      const now = new Date();
      const row: AlcalenStateRow = { ...data, deletedAt: null, createdAt: now, updatedAt: now };
      rows.set(row.id, row);
      return row;
    },
    async upsert({ where, create, update }) {
      const existing = await this.findUnique({ where });
      if (!existing) return this.create({ data: create });
      const updated: AlcalenStateRow = { ...existing, ...update, updatedAt: new Date() };
      rows.set(updated.id, updated);
      return updated;
    },
    async updateMany({ where, data }) {
      let count = 0;
      for (const [id, r] of rows.entries()) {
        if (
          r.id === where.id &&
          r.tenantId === where.tenantId &&
          (where.version === undefined || r.version === where.version) &&
          (where.deletedAt === undefined || r.deletedAt === where.deletedAt)
        ) {
          rows.set(id, { ...r, ...data, updatedAt: new Date() });
          count += 1;
        }
      }
      return { count };
    },
    async deleteMany({ where }) {
      let count = 0;
      for (const [id, r] of rows.entries()) {
        if (r.tenantId === where.tenantId && (where.id === undefined || r.id === where.id)) {
          rows.delete(id);
          count += 1;
        }
      }
      return { count };
    },
  };

  const usageLedger: AlcalenUsageLedgerDelegate = {
    async create({ data }) {
      const row: AlcalenUsageLedgerRow = { ...data, createdAt: new Date() };
      ledger.push(row);
      return row;
    },
    async findMany({ where }) {
      return ledger.filter((r) => r.tenantId === where.tenantId);
    },
  };

  const resolveAuth = createDbAlcalenAuthResolver({
    prisma: {
      apiKey: {
        async findUnique() {
          return null;
        },
      },
      session: {
        async findUnique() {
          return null;
        },
      },
      membership: {
        async findFirst() {
          return null;
        },
      },
    },
    signingSecret: SIGNING_SECRET,
  });

  const handlers = createCustomDomainMailerPrismaRouteHandlers({
    prisma: { alcalenCustomDomainMailerF70: delegate, alcalenUsageLedger: usageLedger },
    resolveAuth,
    signingSecret: SIGNING_SECRET,
  });

  return { handlers, ledger };
}

describe("R18-F70 Custom Domain & White-Label Mailer Prisma Route", () => {
  it("executes full CRUD, idempotency replay, hashed SMTP secret, deliverability readiness, HMAC signature, and optimistic lock 409", async () => {
    const { handlers, ledger } = createTestDeps();
    const token = issueAlcalenBearerToken(
      { sub: "usr-70", tenantId: "tenant-70", roles: ["admin"] },
      SIGNING_SECRET
    );
    const rawSecret = "smtp_live_secret_value_do_not_persist_99";
    const expectedSecretHash = createHmac("sha256", SIGNING_SECRET)
      .update(`tenant-70|${rawSecret}`)
      .digest("hex");
    const body = {
      bookingDomain: "book.acme-health.example",
      senderEmail: "scheduling@acme-health.example",
      dkimSelector: "alcalen1",
      spfVerified: true,
      dkimVerified: true,
      dmarcPolicy: "reject",
      tlsCertificateStatus: "ISSUED",
      smtpApiKeySecret: rawSecret,
    };

    const createRes = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/custom-domain-mailer", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "idem-f70-001",
        },
        body: JSON.stringify(body),
      })
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { data: AlcalenStateRow };
    expect(created.data.payloadJson).not.toContain(rawSecret);

    const payload = JSON.parse(created.data.payloadJson) as Record<string, unknown>;
    expect(payload.deliverabilityReady).toBe(true);
    expect(payload.smtpSecretHash).toBe(expectedSecretHash);
    expect(typeof payload.domainConfigDigest).toBe("string");
    expect(typeof payload.dnsAttestationSignature).toBe("string");
    expect(ledger).toHaveLength(1);

    const replayRes = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/custom-domain-mailer", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "idem-f70-001",
        },
        body: JSON.stringify(body),
      })
    );
    expect(replayRes.status).toBe(200);

    const listRes = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/custom-domain-mailer", {
        headers: { Authorization: `Bearer ${token}` },
      })
    );
    expect(listRes.status).toBe(200);
    const listed = (await listRes.json()) as { data: AlcalenStateRow[] };
    expect(listed.data).toHaveLength(1);

    const patchRes = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/custom-domain-mailer", {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ id: created.data.id, expectedVersion: 1, status: "PENDING_DNS" }),
      })
    );
    expect(patchRes.status).toBe(200);

    const staleRes = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/custom-domain-mailer", {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ id: created.data.id, expectedVersion: 1, status: "SUSPENDED" }),
      })
    );
    expect(staleRes.status).toBe(409);

    const delRes = await handlers.DELETE(
      new Request(`https://alcalen.test/api/v2/alcalen/custom-domain-mailer?id=${created.data.id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      })
    );
    expect(delRes.status).toBe(200);
  });

  it("enforces 401 unauthenticated, 403 cross-tenant IDOR, and 400 DAG cycle rejection", async () => {
    const { handlers } = createTestDeps();
    const unauth = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/custom-domain-mailer")
    );
    expect(unauth.status).toBe(401);

    const token = issueAlcalenBearerToken(
      { sub: "usr-70", tenantId: "tenant-70", roles: ["admin"] },
      SIGNING_SECRET
    );
    const idor = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/custom-domain-mailer?tenantId=tenant-other", {
        headers: { Authorization: `Bearer ${token}` },
      })
    );
    expect(idor.status).toBe(403);

    const cycleRes = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/custom-domain-mailer", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          bookingDomain: "cycle.acme-health.example",
          senderEmail: "mailer@acme-health.example",
          spfVerified: true,
          dkimVerified: false,
          dmarcPolicy: "quarantine",
          tlsCertificateStatus: "PROVISIONING",
          dnsNodes: ["cnameA", "cnameB"],
          dnsEdges: [
            { from: "cnameA", to: "cnameB" },
            { from: "cnameB", to: "cnameA" },
          ],
        }),
      })
    );
    expect(cycleRes.status).toBe(400);
  });
});
