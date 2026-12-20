import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { createDbAlcalenAuthResolver } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateRow,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  compilePreMeetingDossier,
  createPreMeetingAiDossierPrismaRouteHandlers,
  type PreMeetingAiDossierPrismaDeps,
} from "./pre_meeting_ai_dossier_r26_brief_prisma_repository";

const SECRET = "alcalen-f64-pre-meeting-ai-dossier-secret-2026-prod";

function createDossierHarness() {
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
    alcalenPreMeetingAiDossierF64: delegate,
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
  const deps: PreMeetingAiDossierPrismaDeps = { prisma, resolveAuth, signingSecret: SECRET };
  return { handlers: createPreMeetingAiDossierPrismaRouteHandlers(deps), rows, ledger };
}

function bearerHeader(tenantId: string, role: "admin" | "operator" = "admin"): string {
  return `Bearer ${issueAlcalenBearerToken({ sub: "usr_f64", tenantId, roles: [role] }, SECRET)}`;
}

describe("R18-F64 Pre-Meeting AI Dossier & R26 Brief", () => {
  it("computes deterministic dossier digest, HMAC-SHA256 R26 signature, DLP redaction, and SLA status", () => {
    const first = compilePreMeetingDossier({
      tenantId: "tenant_ai_a",
      bookingId: "bk_dossier_01",
      hostUserId: "usr_host_01",
      accountDomain: "AcmeCorp.EXAMPLE",
      r26BriefTemplateId: "r26_exec_brief_v1",
      enrichmentSources: ["crm", "billing", "support_tickets"],
      leadTimeMinutes: 30,
      dlpRedactionEnabled: true,
      generationLatencyMs: 420,
      signingSecret: SECRET,
    });
    const second = compilePreMeetingDossier({
      tenantId: "tenant_ai_a",
      bookingId: "bk_dossier_01",
      hostUserId: "usr_host_01",
      accountDomain: "acmecorp.example",
      r26BriefTemplateId: "r26_exec_brief_v1",
      enrichmentSources: ["support_tickets", "crm", "billing"],
      leadTimeMinutes: 30,
      dlpRedactionEnabled: true,
      generationLatencyMs: 420,
      signingSecret: SECRET,
    });

    expect(first.dossierDigest).toBe(second.dossierDigest);
    expect(first.dossierDigest.length).toBe(64);
    expect(first.r26BriefSignature).toBe(second.r26BriefSignature);
    expect(first.r26BriefSignature).toBe(
      createHmac("sha256", SECRET)
        .update(`${first.dossierDigest}|r26_exec_brief_v1|${first.talkingPointCount}`)
        .digest("hex")
    );
    expect(first.talkingPointCount).toBe(5);
    expect(first.slaCompliant).toBe(true);
    expect(first.dlpRedactionApplied).toBe(true);
    expect(first.redactedSourceCount).toBe(2);
    expect(first.degradedFallback).toBe(false);
    expect(first.briefMode).toBe("R26_FULL");

    const degraded = compilePreMeetingDossier({
      tenantId: "tenant_ai_a",
      bookingId: "bk_dossier_02",
      hostUserId: "usr_host_01",
      accountDomain: "acmecorp.example",
      r26BriefTemplateId: "r26_exec_brief_v1",
      enrichmentSources: ["crm", "prior_notes", "billing"],
      leadTimeMinutes: 15,
      dlpRedactionEnabled: false,
      generationLatencyMs: 2450,
      signingSecret: SECRET,
      degraded: true,
    });
    expect(degraded.slaCompliant).toBe(false);
    expect(degraded.dlpRedactionApplied).toBe(false);
    expect(degraded.redactedSourceCount).toBe(0);
    expect(degraded.degradedFallback).toBe(true);
    expect(degraded.talkingPointCount).toBe(2);
    expect(degraded.briefMode).toBe("R26_DEGRADED_TEMPLATE");
  });

  it("supports full authenticated CRUD lifecycle with idempotency, GET list, and optimistic locking", async () => {
    const { handlers } = createDossierHarness();
    const auth = bearerHeader("tenant_ai_a");

    const created = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/pre-meeting-ai-dossier-r26-brief", {
        method: "POST",
        headers: {
          authorization: auth,
          "content-type": "application/json",
          "idempotency-key": "f64-dossier-001",
        },
        body: JSON.stringify({
          bookingId: "bk_r26_9001",
          hostUserId: "usr_exec_42",
          accountDomain: "northstar.example",
          enrichmentSources: ["crm", "linkedin_public", "billing"],
          leadTimeMinutes: 45,
          dlpRedactionEnabled: true,
          generationLatencyMs: 650,
        }),
      })
    );
    expect(created.status).toBe(201);
    expect(created.headers.get("cache-control")).toBe("no-store");
    const createdBody = (await created.json()) as { data: { id: string; payloadJson: string } };
    const payload = JSON.parse(createdBody.data.payloadJson) as {
      contractVersion: string;
      dossierDigest: string;
      r26BriefSignature: string;
      talkingPointCount: number;
      slaCompliant: boolean;
      dlpRedactionApplied: boolean;
      redactedSourceCount: number;
      r26BriefTemplateId: string;
    };
    expect(payload.contractVersion).toBe("internal.core.v1");
    expect(payload.dossierDigest.length).toBe(64);
    expect(payload.r26BriefSignature).toBe(
      createHmac("sha256", SECRET)
        .update(`${payload.dossierDigest}|${payload.r26BriefTemplateId}|${payload.talkingPointCount}`)
        .digest("hex")
    );
    expect(payload.slaCompliant).toBe(true);
    expect(payload.dlpRedactionApplied).toBe(true);
    expect(payload.redactedSourceCount).toBe(1);

    const dedup = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/pre-meeting-ai-dossier-r26-brief", {
        method: "POST",
        headers: {
          authorization: auth,
          "content-type": "application/json",
          "idempotency-key": "f64-dossier-001",
        },
        body: JSON.stringify({
          bookingId: "bk_r26_9001",
          hostUserId: "usr_exec_42",
          accountDomain: "northstar.example",
          enrichmentSources: ["crm", "linkedin_public", "billing"],
          leadTimeMinutes: 45,
          dlpRedactionEnabled: true,
          generationLatencyMs: 650,
        }),
      })
    );
    expect(dedup.status).toBe(200);

    const listed = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/pre-meeting-ai-dossier-r26-brief", {
        headers: { authorization: auth },
      })
    );
    expect(listed.status).toBe(200);
    const listedBody = (await listed.json()) as { data: Array<{ id: string }> };
    expect(listedBody.data.length).toBe(1);
    expect(listedBody.data[0].id).toBe(createdBody.data.id);

    const conflict = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/pre-meeting-ai-dossier-r26-brief", {
        method: "PATCH",
        headers: { authorization: auth, "content-type": "application/json" },
        body: JSON.stringify({ id: createdBody.data.id, expectedVersion: 5, status: "DELIVERED" }),
      })
    );
    expect(conflict.status).toBe(409);

    const patched = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/pre-meeting-ai-dossier-r26-brief", {
        method: "PATCH",
        headers: { authorization: auth, "content-type": "application/json" },
        body: JSON.stringify({
          id: createdBody.data.id,
          expectedVersion: 1,
          status: "DELIVERED",
          generationLatencyMs: 510,
        }),
      })
    );
    expect(patched.status).toBe(200);

    const deleted = await handlers.DELETE(
      new Request(
        `https://alcalen.test/api/v2/alcalen/pre-meeting-ai-dossier-r26-brief?id=${createdBody.data.id}`,
        {
          method: "DELETE",
          headers: { authorization: auth },
        }
      )
    );
    expect(deleted.status).toBe(200);
  });

  it("enforces 401 unauth, 403 cross-tenant isolation, and 400 Kahn DAG cycle guard", async () => {
    const { handlers } = createDossierHarness();
    const unauth = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/pre-meeting-ai-dossier-r26-brief")
    );
    expect(unauth.status).toBe(401);

    const crossTenant = await handlers.GET(
      new Request(
        "https://alcalen.test/api/v2/alcalen/pre-meeting-ai-dossier-r26-brief?tenantId=tenant_other",
        {
          headers: { authorization: bearerHeader("tenant_ai_a") },
        }
      )
    );
    expect(crossTenant.status).toBe(403);

    const cycle = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/pre-meeting-ai-dossier-r26-brief", {
        method: "POST",
        headers: {
          authorization: bearerHeader("tenant_ai_a"),
          "content-type": "application/json",
          "idempotency-key": "f64-cycle-001",
        },
        body: JSON.stringify({
          bookingId: "bk_cycle_01",
          hostUserId: "usr_cycle_01",
          accountDomain: "cycle.example",
          enrichmentSources: ["crm"],
          pipelineNodes: ["enrich", "redact", "brief"],
          pipelineEdges: [
            { from: "enrich", to: "redact" },
            { from: "redact", to: "brief" },
            { from: "brief", to: "enrich" },
          ],
        }),
      })
    );
    expect(cycle.status).toBe(400);
  });
});
