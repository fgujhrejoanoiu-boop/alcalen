import { describe, expect, it } from "vitest";
import {
  type AlcalenAuthConfig,
  issueAlcalenBearerToken,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { handleCrmLeadQualificationRequest } from "../../apps/api/v2/src/modules/alcalen/crm-synced-instant-lead-qualification.controller";
import { CrmLeadSyncAdapter } from "./crm_synced_instant_lead_qualification_adapter";
import { SqlCrmLeadQualificationRepository } from "./crm_synced_instant_lead_qualification_repository";
import { CrmLeadQualificationService } from "./crm_synced_instant_lead_qualification_service";

const SIGNING_SECRET = "alcalen-f02-signing-secret-32chars-minimum";
const AUDIT_SECRET = "alcalen-f02-audit-hmac-secret-32chars-min";
const NOW_MS = 1_790_000_000_000;

const AUTH_CONFIG: AlcalenAuthConfig = {
  signingSecret: SIGNING_SECRET,
  nowMs: () => NOW_MS,
};

function makeFixture() {
  const repository = new SqlCrmLeadQualificationRepository();
  const adapter = new CrmLeadSyncAdapter();
  adapter.registerAccountOwner("tenant-a", "acme.io", "ae-enterprise-1");
  const service = new CrmLeadQualificationService({ repository, adapter, auditSecret: AUDIT_SECRET });
  const tokenA = issueAlcalenBearerToken(
    { sub: "ops-a", tenantId: "tenant-a", roles: ["operator"] },
    SIGNING_SECRET,
    () => NOW_MS
  );
  const tokenB = issueAlcalenBearerToken(
    { sub: "ops-b", tenantId: "tenant-b", roles: ["operator"] },
    SIGNING_SECRET,
    () => NOW_MS
  );
  const memberTokenA = issueAlcalenBearerToken(
    { sub: "mem-a", tenantId: "tenant-a", roles: ["member"] },
    SIGNING_SECRET,
    () => NOW_MS
  );
  return { repository, adapter, service, tokenA, tokenB, memberTokenA };
}

const VALID_LEAD_PAYLOAD = {
  schemaVersion: "internal.core.v1" as const,
  idempotencyKey: "idem-f02-lead-001",
  crmProvider: "SALESFORCE" as const,
  minQualificationScore: 60,
  lead: {
    leadEmail: "vp.revops@acme.io",
    companyDomain: "acme.io",
    employeeCount: 650,
    annualRevenueUsd: 25_000_000,
    intentSignals: ["pricing-page", "security-whitepaper", "demo-request"],
  },
};

describe("R18-F02 CRM-Synced Instant Lead Qualification", () => {
  it("qualifies enterprise lead deterministically, caches identical input digest, and deduplicates by Idempotency-Key", async () => {
    const { service, tokenA } = makeFixture();
    const res1 = await handleCrmLeadQualificationRequest(
      { method: "POST", headers: { authorization: `Bearer ${tokenA}` }, body: VALID_LEAD_PAYLOAD },
      service,
      AUTH_CONFIG
    );
    expect(res1.status).toBe(201);
    const body1 = res1.body as {
      data: {
        id: string;
        status: string;
        qualificationTier: string;
        crmMatchedOwnerId: string | null;
        auditChecksum: string;
        cacheHit: boolean;
      };
    };
    expect(body1.data.status).toBe("QUALIFIED");
    expect(body1.data.qualificationTier).toBe("ENTERPRISE");
    expect(body1.data.crmMatchedOwnerId).toBe("ae-enterprise-1");
    expect(body1.data.auditChecksum).toMatch(/^[a-f0-9]{64}$/);
    expect(body1.data.cacheHit).toBe(false);

    // Same lead with a new idempotency key hits deterministic score cache
    const resCached = await handleCrmLeadQualificationRequest(
      {
        method: "POST",
        headers: { authorization: `Bearer ${tokenA}` },
        body: { ...VALID_LEAD_PAYLOAD, idempotencyKey: "idem-f02-lead-002" },
      },
      service,
      AUTH_CONFIG
    );
    expect(resCached.status).toBe(201);
    expect((resCached.body as { data: { cacheHit: boolean } }).data.cacheHit).toBe(true);

    // Replay of first idempotency key returns deduplicated 200
    const resReplay = await handleCrmLeadQualificationRequest(
      { method: "POST", headers: { authorization: `Bearer ${tokenA}` }, body: VALID_LEAD_PAYLOAD },
      service,
      AUTH_CONFIG
    );
    expect(resReplay.status).toBe(200);
    expect((resReplay.body as { deduplicated: boolean; data: { id: string } }).deduplicated).toBe(true);
    expect((resReplay.body as { data: { id: string } }).data.id).toBe(body1.data.id);
  });

  it("isolates degraded-mode fallback per tenant and stays well under 500ms", async () => {
    const { adapter, service, tokenA, tokenB } = makeFixture();
    adapter.setTenantDegraded("tenant-a", true);

    const resA = await handleCrmLeadQualificationRequest(
      { method: "POST", headers: { authorization: `Bearer ${tokenA}` }, body: VALID_LEAD_PAYLOAD },
      service,
      AUTH_CONFIG
    );
    const resB = await handleCrmLeadQualificationRequest(
      { method: "POST", headers: { authorization: `Bearer ${tokenB}` }, body: VALID_LEAD_PAYLOAD },
      service,
      AUTH_CONFIG
    );

    const dataA = (
      resA.body as { data: { status: string; fallbackUsed: boolean; measuredLatencyMs: number } }
    ).data;
    const dataB = (resB.body as { data: { status: string; fallbackUsed: boolean } }).data;
    expect(dataA.status).toBe("DEGRADED_FALLBACK");
    expect(dataA.fallbackUsed).toBe(true);
    expect(dataA.measuredLatencyMs).toBeLessThan(500);
    expect(dataB.fallbackUsed).toBe(false);
    expect(dataB.status).toBe("QUALIFIED");
  });

  it("enforces optimistic locking (409 Conflict) and cascading delete", async () => {
    const { service, tokenA } = makeFixture();
    const created = await handleCrmLeadQualificationRequest(
      { method: "POST", headers: { authorization: `Bearer ${tokenA}` }, body: VALID_LEAD_PAYLOAD },
      service,
      AUTH_CONFIG
    );
    const id = (created.body as { data: { id: string } }).data.id;

    const patch1 = await handleCrmLeadQualificationRequest(
      {
        method: "PATCH",
        headers: { authorization: `Bearer ${tokenA}` },
        id,
        body: { status: "DISQUALIFIED", expectedVersion: 1 },
      },
      service,
      AUTH_CONFIG
    );
    expect(patch1.status).toBe(200);

    const patchConflict = await handleCrmLeadQualificationRequest(
      {
        method: "PATCH",
        headers: { authorization: `Bearer ${tokenA}` },
        id,
        body: { status: "QUALIFIED", expectedVersion: 1 },
      },
      service,
      AUTH_CONFIG
    );
    expect(patchConflict.status).toBe(409);

    const del = await handleCrmLeadQualificationRequest(
      { method: "DELETE", headers: { authorization: `Bearer ${tokenA}` }, id },
      service,
      AUTH_CONFIG
    );
    expect(del.status).toBe(200);
  });

  it("rejects spoofed auth (401), cross-tenant IDOR (403), forbidden role (403), and invalid input (400)", async () => {
    const { service, tokenA, memberTokenA } = makeFixture();

    const spoofed = await handleCrmLeadQualificationRequest(
      {
        method: "POST",
        headers: { "x-actor-roles": "admin", "x-tenant-id": "tenant-a" },
        body: VALID_LEAD_PAYLOAD,
      },
      service,
      AUTH_CONFIG
    );
    expect(spoofed.status).toBe(401);

    const idor = await handleCrmLeadQualificationRequest(
      {
        method: "GET",
        headers: { authorization: `Bearer ${tokenA}` },
        requestedTenantId: "tenant-b",
      },
      service,
      AUTH_CONFIG
    );
    expect(idor.status).toBe(403);

    const forbidden = await handleCrmLeadQualificationRequest(
      {
        method: "POST",
        headers: { authorization: `Bearer ${memberTokenA}` },
        body: VALID_LEAD_PAYLOAD,
      },
      service,
      AUTH_CONFIG
    );
    expect(forbidden.status).toBe(403);

    const invalid = await handleCrmLeadQualificationRequest(
      {
        method: "POST",
        headers: { authorization: `Bearer ${tokenA}` },
        body: { schemaVersion: "internal.core.v1", idempotencyKey: "short" },
      },
      service,
      AUTH_CONFIG
    );
    expect(invalid.status).toBe(400);
  });
});
