import { describe, expect, it } from "vitest";
import type { AlcalenAuthConfig } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import {
  HIPAA_CLINICAL_SLOTS_ROUTE,
  handleHipaaClinicalSlotRequest,
} from "../../apps/api/v2/src/modules/alcalen/hipaa-safe-clinical-appointment-slots.controller";
import {
  decryptPhiMetadata,
  encryptPhiMetadata,
  HipaaClinicalSlotAdapter,
  SES2_FALLBACK_CODE,
} from "./hipaa_safe_clinical_appointment_slots_adapter";
import {
  OptimisticLockConflictError,
  SqlHipaaClinicalSlotRepository,
} from "./hipaa_safe_clinical_appointment_slots_repository";
import type {
  HipaaClinicalSlotRequest,
  HipaaPolicyRule,
} from "./hipaa_safe_clinical_appointment_slots_schema";
import type { HipaaDomainEvent } from "./hipaa_safe_clinical_appointment_slots_service";
import {
  CyclicPolicyGraphError,
  evaluatePolicyDag,
  HIPAA_CLINICAL_SLOT_EVENT_TYPE,
  HipaaClinicalSlotService,
  HipaaComplianceBoundaryError,
} from "./hipaa_safe_clinical_appointment_slots_service";

const TEST_SIGNING_SECRET = "alcalen-r18-f05-test-hmac-signing-secret-256";
const TEST_PHI_KEY = "alcalen-r18-f05-test-phi-master-key-material";

const VALID_POLICY_RULES: readonly HipaaPolicyRule[] = [
  {
    ruleId: "rule-baa",
    description: "Require active signed Business Associate Agreement",
    dependsOn: [],
    effect: "ALLOW",
    conditionKey: "baa_signed",
    requiredValue: true,
  },
  {
    ruleId: "rule-consent",
    description: "Require explicit patient consent after BAA verification",
    dependsOn: ["rule-baa"],
    effect: "ALLOW",
    conditionKey: "patient_consent",
    requiredValue: true,
  },
  {
    ruleId: "rule-encryption",
    description: "Require AES-256-GCM PHI encryption",
    dependsOn: ["rule-consent"],
    effect: "REQUIRE_ENCRYPTION",
    conditionKey: "phi_encrypted",
    requiredValue: true,
  },
];

function buildValidRequest(overrides?: Partial<HipaaClinicalSlotRequest>): HipaaClinicalSlotRequest {
  return {
    schemaVersion: "v1",
    providerId: "dr-meridian-101",
    slotStartIso: "2026-12-20T14:00:00.000Z",
    slotEndIso: "2026-12-20T14:30:00.000Z",
    baaSigned: true,
    patientConsentRecorded: true,
    minimumNecessaryVerified: true,
    tlsInTransitVerified: true,
    providerLicensed: true,
    policyRules: [...VALID_POLICY_RULES],
    phiMetadata: {
      patientRef: "PAT-994821-CONFIDENTIAL",
      clinicalReasonCode: "ICD10-Z00.00",
      insurancePlanCode: "PPO-GOLD-44",
    },
    ...overrides,
  };
}

function createHarness() {
  const repository = new SqlHipaaClinicalSlotRepository();
  const adapter = new HipaaClinicalSlotAdapter({
    masterKeySecret: TEST_PHI_KEY,
  });
  const emittedEvents: HipaaDomainEvent[] = [];
  const service = new HipaaClinicalSlotService({
    repository,
    adapter,
    eventPublisher: {
      publish: (event) => {
        emittedEvents.push(event);
      },
    },
  });
  const authConfig: AlcalenAuthConfig = {
    signingSecret: TEST_SIGNING_SECRET,
  };
  return { repository, adapter, service, authConfig, emittedEvents };
}

describe("R18-F05 HIPAA-Safe Clinical Appointment Slots", () => {
  it("evaluates acyclic DAG policy rules, seals PHI with AES-256-GCM, and emits v1 event without plaintext PHI", async () => {
    const { repository, adapter, service, emittedEvents } = createHarness();
    const request = buildValidRequest();

    const result = await service.createClinicalSlot(
      {
        tenantId: "tenant-clinic-a",
        actorId: "clinician-1",
        idempotencyKey: "idem-f05-001",
      },
      request
    );

    expect(result.idempotentReplay).toBe(false);
    expect(result.degradedMode).toBe(false);
    expect(result.slot.status).toBe("ACTIVE");
    expect(result.slot.version).toBe(1);
    expect(result.slot.phiSealed).toBe(true);
    expect(result.slot.phiEncryptionAlgorithm).toBe("AES-256-GCM");
    expect(result.slot.policyDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(result.slot.auditChecksum).toMatch(/^[a-f0-9]{64}$/);

    // Verify zero plaintext PHI appears in public response or emitted event
    const serializedResult = JSON.stringify(result);
    expect(serializedResult).not.toContain("PAT-994821-CONFIDENTIAL");
    expect(serializedResult).not.toContain("ICD10-Z00.00");
    expect(emittedEvents).toHaveLength(1);
    expect(emittedEvents[0].eventType).toBe(HIPAA_CLINICAL_SLOT_EVENT_TYPE);
    expect(JSON.stringify(emittedEvents[0])).not.toContain("PAT-994821-CONFIDENTIAL");

    // Verify stored ciphertext decrypts cleanly for owning tenant and fails for another tenant (AAD binding)
    const persisted = await repository.findById("tenant-clinic-a", result.slot.id);
    expect(persisted).not.toBeNull();
    if (persisted !== null) {
      expect(persisted.encryptedPhiBlob).not.toContain("PAT-994821-CONFIDENTIAL");
      const unsealed = adapter.unsealPhi("tenant-clinic-a", {
        encryptedPhiBlob: persisted.encryptedPhiBlob,
        phiIv: persisted.phiIv,
        phiAuthTag: persisted.phiAuthTag,
      });
      expect(unsealed.patientRef).toBe("PAT-994821-CONFIDENTIAL");
      expect(unsealed.clinicalReasonCode).toBe("ICD10-Z00.00");

      expect(() =>
        decryptPhiMetadata(
          "tenant-clinic-b",
          {
            encryptedPhiBlob: persisted.encryptedPhiBlob,
            phiIv: persisted.phiIv,
            phiAuthTag: persisted.phiAuthTag,
          },
          TEST_PHI_KEY
        )
      ).toThrow();
    }
  });

  it("verifies AES-256-GCM round-trip encryption and rejects tampered auth tags", () => {
    const sealed = encryptPhiMetadata(
      "tenant-crypto",
      {
        patientRef: "PAT-AES-777",
        clinicalReasonCode: "ICD10-J06.9",
      },
      TEST_PHI_KEY
    );

    const decrypted = decryptPhiMetadata("tenant-crypto", sealed, TEST_PHI_KEY);
    expect(decrypted.patientRef).toBe("PAT-AES-777");

    const tamperedTag = Buffer.from(sealed.phiAuthTag, "base64");
    tamperedTag[0] ^= 0xff;
    expect(() =>
      decryptPhiMetadata(
        "tenant-crypto",
        {
          ...sealed,
          phiAuthTag: tamperedTag.toString("base64"),
        },
        TEST_PHI_KEY
      )
    ).toThrow();
  });

  it("maintains tamper-evident SHA-256 hash-chained audit trail across create and update", async () => {
    const { service } = createHarness();

    const created = await service.createClinicalSlot(
      {
        tenantId: "tenant-audit",
        actorId: "admin-1",
        idempotencyKey: "idem-audit-1",
      },
      buildValidRequest()
    );

    const updated = await service.updateClinicalSlot(
      {
        tenantId: "tenant-audit",
        actorId: "admin-1",
      },
      created.slot.id,
      {
        schemaVersion: "v1",
        expectedVersion: 1,
        status: "LOCKED",
      }
    );

    expect(updated.slot.version).toBe(2);
    expect(updated.slot.prevAuditHash).toBe(created.slot.auditChecksum);
    expect(updated.slot.auditChecksum).not.toBe(created.slot.auditChecksum);

    const verification = await service.verifyAuditChain("tenant-audit");
    expect(verification.valid).toBe(true);
    expect(verification.checkedLinks).toBe(2);
    expect(verification.brokenAtSequence).toBeNull();
  });

  it("deduplicates replays by composite (tenantId, Idempotency-Key)", async () => {
    const { service, authConfig } = createHarness();
    const token = issueAlcalenBearerToken(
      { sub: "op-1", tenantId: "tenant-idem", roles: ["operator"] },
      TEST_SIGNING_SECRET
    );

    const first = await handleHipaaClinicalSlotRequest(
      {
        method: "POST",
        path: HIPAA_CLINICAL_SLOTS_ROUTE,
        headers: {
          authorization: `Bearer ${token}`,
          "idempotency-key": "idem-replay-key-99",
        },
        body: buildValidRequest(),
      },
      { service, authConfig }
    );
    expect(first.status).toBe(201);
    expect(first.headers["Cache-Control"]).toBe("no-store");

    const second = await handleHipaaClinicalSlotRequest(
      {
        method: "POST",
        path: HIPAA_CLINICAL_SLOTS_ROUTE,
        headers: {
          authorization: `Bearer ${token}`,
          "idempotency-key": "idem-replay-key-99",
        },
        body: buildValidRequest(),
      },
      { service, authConfig }
    );
    expect(second.status).toBe(200);
    const firstBody = first.body as { data: { id: string } };
    const secondBody = second.body as {
      data: { id: string };
      meta: { idempotentReplay: boolean };
    };
    expect(secondBody.data.id).toBe(firstBody.data.id);
    expect(secondBody.meta.idempotentReplay).toBe(true);
  });

  it("enforces per-tenant degraded-mode Set with [SES-2] deterministic fallback in <45ms without affecting other tenants", async () => {
    const { adapter, service } = createHarness();

    adapter.markTenantDegraded("tenant-degraded");
    expect(adapter.isTenantDegraded("tenant-degraded")).toBe(true);
    expect(adapter.isTenantDegraded("tenant-healthy")).toBe(false);

    const degradedResult = await service.createClinicalSlot(
      {
        tenantId: "tenant-degraded",
        actorId: "op-1",
        idempotencyKey: "idem-deg-1",
      },
      buildValidRequest()
    );

    expect(degradedResult.degradedMode).toBe(true);
    expect(degradedResult.fallbackCode).toBe(SES2_FALLBACK_CODE);
    expect(degradedResult.slot.status).toBe("DEGRADED_FALLBACK");
    expect(degradedResult.latencyMs).toBeLessThan(45);

    const healthyResult = await service.createClinicalSlot(
      {
        tenantId: "tenant-healthy",
        actorId: "op-2",
        idempotencyKey: "idem-hlth-1",
      },
      buildValidRequest()
    );

    expect(healthyResult.degradedMode).toBe(false);
    expect(healthyResult.fallbackCode).toBeNull();
    expect(healthyResult.slot.status).toBe("ACTIVE");
  });

  it("streams async progress frames through COMPLETED", async () => {
    const { service, authConfig } = createHarness();
    const token = issueAlcalenBearerToken(
      { sub: "op-stream", tenantId: "tenant-stream", roles: ["operator"] },
      TEST_SIGNING_SECRET
    );

    const response = await handleHipaaClinicalSlotRequest(
      {
        method: "POST",
        path: HIPAA_CLINICAL_SLOTS_ROUTE,
        headers: {
          authorization: `Bearer ${token}`,
          "idempotency-key": "idem-stream-1",
        },
        query: { streamProgress: true },
        body: buildValidRequest(),
      },
      { service, authConfig }
    );

    expect(response.status).toBe(201);
    const body = response.body as {
      progress: Array<{ stage: string; progressPercent: number }>;
    };
    expect(body.progress.length).toBeGreaterThanOrEqual(5);
    expect(body.progress[0].stage).toBe("VALIDATING_SCHEMA");
    expect(body.progress[body.progress.length - 1].stage).toBe("COMPLETED");
    expect(body.progress[body.progress.length - 1].progressPercent).toBe(100);
  });

  it("rejects cyclic policy DAG graphs with CyclicPolicyGraphError and HTTP 400", async () => {
    const cyclicRules: HipaaPolicyRule[] = [
      {
        ruleId: "rule-a",
        description: "Rule A depends on B",
        dependsOn: ["rule-b"],
        effect: "ALLOW",
        conditionKey: "baa_signed",
        requiredValue: true,
      },
      {
        ruleId: "rule-b",
        description: "Rule B depends on A",
        dependsOn: ["rule-a"],
        effect: "ALLOW",
        conditionKey: "patient_consent",
        requiredValue: true,
      },
    ];

    expect(() =>
      evaluatePolicyDag(cyclicRules, {
        baa_signed: true,
        patient_consent: true,
        minimum_necessary: true,
        tls_in_transit: true,
        phi_encrypted: true,
        provider_licensed: true,
      })
    ).toThrow(CyclicPolicyGraphError);

    const { service, authConfig } = createHarness();
    const token = issueAlcalenBearerToken(
      { sub: "admin-1", tenantId: "tenant-cycle", roles: ["admin"] },
      TEST_SIGNING_SECRET
    );

    const res = await handleHipaaClinicalSlotRequest(
      {
        method: "POST",
        path: HIPAA_CLINICAL_SLOTS_ROUTE,
        headers: {
          authorization: `Bearer ${token}`,
          "idempotency-key": "idem-cycle-1",
        },
        body: buildValidRequest({ policyRules: cyclicRules }),
      },
      { service, authConfig }
    );

    expect(res.status).toBe(400);
    expect((res.body as { error: { code: string } }).error.code).toBe("CYCLIC_POLICY_GRAPH");
  });

  it("fails closed when BAA or patient consent is missing (normal and degraded mode)", async () => {
    const { adapter, service, authConfig } = createHarness();

    await expect(
      service.createClinicalSlot(
        {
          tenantId: "tenant-baa-fail",
          actorId: "admin-1",
          idempotencyKey: "idem-no-baa",
        },
        buildValidRequest({ baaSigned: false })
      )
    ).rejects.toThrow(HipaaComplianceBoundaryError);

    adapter.markTenantDegraded("tenant-baa-fail");
    const token = issueAlcalenBearerToken(
      { sub: "admin-1", tenantId: "tenant-baa-fail", roles: ["admin"] },
      TEST_SIGNING_SECRET
    );

    const res = await handleHipaaClinicalSlotRequest(
      {
        method: "POST",
        path: HIPAA_CLINICAL_SLOTS_ROUTE,
        headers: {
          authorization: `Bearer ${token}`,
          "idempotency-key": "idem-no-consent-degraded",
        },
        body: buildValidRequest({ patientConsentRecorded: false }),
      },
      { service, authConfig }
    );

    expect(res.status).toBe(403);
  });

  it("returns 401 on missing credentials and spoofed identity headers", async () => {
    const { service, authConfig } = createHarness();

    const missingAuth = await handleHipaaClinicalSlotRequest(
      {
        method: "GET",
        path: HIPAA_CLINICAL_SLOTS_ROUTE,
        headers: {},
      },
      { service, authConfig }
    );
    expect(missingAuth.status).toBe(401);
    expect(missingAuth.headers["Cache-Control"]).toBe("no-store");

    const spoofedAuth = await handleHipaaClinicalSlotRequest(
      {
        method: "POST",
        path: HIPAA_CLINICAL_SLOTS_ROUTE,
        headers: {
          "x-actor-roles": "admin",
          "x-actor-id": "spoofed-root",
          "idempotency-key": "idem-spoof",
        },
        body: buildValidRequest(),
      },
      { service, authConfig }
    );
    expect(spoofedAuth.status).toBe(401);
    expect((spoofedAuth.body as { error: { code: string } }).error.code).toBe("SPOOFED_IDENTITY_REJECTED");
  });

  it("returns 403 on cross-tenant IDOR and forbidden roles", async () => {
    const { service, authConfig } = createHarness();

    const tenantAToken = issueAlcalenBearerToken(
      { sub: "admin-a", tenantId: "tenant-a", roles: ["admin"] },
      TEST_SIGNING_SECRET
    );
    const tenantBToken = issueAlcalenBearerToken(
      { sub: "admin-b", tenantId: "tenant-b", roles: ["admin"] },
      TEST_SIGNING_SECRET
    );
    const memberToken = issueAlcalenBearerToken(
      { sub: "member-a", tenantId: "tenant-a", roles: ["member"] },
      TEST_SIGNING_SECRET
    );

    const created = await handleHipaaClinicalSlotRequest(
      {
        method: "POST",
        path: HIPAA_CLINICAL_SLOTS_ROUTE,
        headers: {
          authorization: `Bearer ${tenantAToken}`,
          "idempotency-key": "idem-idor-1",
        },
        body: buildValidRequest(),
      },
      { service, authConfig }
    );
    expect(created.status).toBe(201);
    const slotId = (created.body as { data: { id: string } }).data.id;

    // Cross-tenant IDOR GET
    const idorGet = await handleHipaaClinicalSlotRequest(
      {
        method: "GET",
        path: HIPAA_CLINICAL_SLOTS_ROUTE,
        headers: { authorization: `Bearer ${tenantBToken}` },
        params: { id: slotId },
      },
      { service, authConfig }
    );
    expect(idorGet.status).toBe(403);
    expect((idorGet.body as { error: { code: string } }).error.code).toBe("CROSS_TENANT_FORBIDDEN");

    // Forbidden role (member cannot create or read clinical HIPAA slots)
    const forbiddenRole = await handleHipaaClinicalSlotRequest(
      {
        method: "POST",
        path: HIPAA_CLINICAL_SLOTS_ROUTE,
        headers: {
          authorization: `Bearer ${memberToken}`,
          "idempotency-key": "idem-member-denied",
        },
        body: buildValidRequest(),
      },
      { service, authConfig }
    );
    expect(forbiddenRole.status).toBe(403);
    expect((forbiddenRole.body as { error: { code: string } }).error.code).toBe("FORBIDDEN_ROLE");
  });

  it("returns 400 on invalid schema and 409 on optimistic lock conflict, and supports cascading DELETE", async () => {
    const { repository, service, authConfig } = createHarness();
    const token = issueAlcalenBearerToken(
      { sub: "admin-ops", tenantId: "tenant-ops", roles: ["admin"] },
      TEST_SIGNING_SECRET
    );

    // 400 invalid schema (end before start)
    const invalidSchemaRes = await handleHipaaClinicalSlotRequest(
      {
        method: "POST",
        path: HIPAA_CLINICAL_SLOTS_ROUTE,
        headers: {
          authorization: `Bearer ${token}`,
          "idempotency-key": "idem-invalid-window",
        },
        body: buildValidRequest({
          slotStartIso: "2026-12-20T15:00:00.000Z",
          slotEndIso: "2026-12-20T14:00:00.000Z",
        }),
      },
      { service, authConfig }
    );
    expect(invalidSchemaRes.status).toBe(400);
    expect((invalidSchemaRes.body as { error: { code: string } }).error.code).toBe("SCHEMA_VALIDATION_ERROR");

    // Create valid slot (version 1)
    const created = await handleHipaaClinicalSlotRequest(
      {
        method: "POST",
        path: HIPAA_CLINICAL_SLOTS_ROUTE,
        headers: {
          authorization: `Bearer ${token}`,
          "idempotency-key": "idem-lock-1",
        },
        body: buildValidRequest(),
      },
      { service, authConfig }
    );
    expect(created.status).toBe(201);
    const slotId = (created.body as { data: { id: string } }).data.id;

    // 409 optimistic lock conflict (expectedVersion 99 !== 1)
    await expect(
      service.updateClinicalSlot({ tenantId: "tenant-ops", actorId: "admin-ops" }, slotId, {
        schemaVersion: "v1",
        expectedVersion: 99,
        status: "LOCKED",
      })
    ).rejects.toThrow(OptimisticLockConflictError);

    const conflictRes = await handleHipaaClinicalSlotRequest(
      {
        method: "PATCH",
        path: HIPAA_CLINICAL_SLOTS_ROUTE,
        headers: { authorization: `Bearer ${token}` },
        params: { id: slotId },
        body: { schemaVersion: "v1", expectedVersion: 99, status: "LOCKED" },
      },
      { service, authConfig }
    );
    expect(conflictRes.status).toBe(409);
    expect((conflictRes.body as { error: { code: string } }).error.code).toBe("OPTIMISTIC_LOCK_CONFLICT");

    // Cascading DELETE
    const deleteRes = await handleHipaaClinicalSlotRequest(
      {
        method: "DELETE",
        path: HIPAA_CLINICAL_SLOTS_ROUTE,
        headers: { authorization: `Bearer ${token}` },
        params: { id: slotId },
      },
      { service, authConfig }
    );
    expect(deleteRes.status).toBe(200);
    expect(await repository.findById("tenant-ops", slotId)).toBeNull();
    expect(await repository.getAuditChain("tenant-ops", slotId)).toHaveLength(0);
  });
});
