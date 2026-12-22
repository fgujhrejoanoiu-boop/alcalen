import { describe, expect, it } from "vitest";
import type { AlcalenAuthConfig } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import type { PaymentGatedControllerDeps } from "../../apps/api/v2/src/modules/alcalen/payment-gated-consultations-no-show.controller";
import {
  handlePaymentGatedRequest,
  WEBHOOK_ROUTE,
} from "../../apps/api/v2/src/modules/alcalen/payment-gated-consultations-no-show.controller";
import type { ScoringPoolClient } from "./payment_gated_consultations_no_show_adapter";
import { computeWebhookSignature, PaymentGatedAdapter } from "./payment_gated_consultations_no_show_adapter";
import { SqlPaymentGatedRepository } from "./payment_gated_consultations_no_show_repository";
import type { PaymentGatedRequest, PaymentGatedState } from "./payment_gated_consultations_no_show_schema";
import type { DomainEventEnvelope } from "./payment_gated_consultations_no_show_service";
import {
  PAYMENT_GATED_EVENT_TYPE,
  PaymentGatedConsultationsNoShowService,
} from "./payment_gated_consultations_no_show_service";

const SIGNING_SECRET = "alcalen-test-signing-secret-32chars!";
const WEBHOOK_SECRET = "alcalen-webhook-hmac-secret-32chars!";

function buildValidRequest(overrides?: Partial<PaymentGatedRequest>): PaymentGatedRequest {
  return {
    schemaVersion: "1.0",
    idempotencyKey: "idem-consult-2026-0001",
    consultation: {
      bookingId: "bk_9001",
      attendeeId: "att_42",
      consultationType: "strategy-review",
      scheduledStartIso: "2026-12-25T15:00:00Z",
      leadTimeHours: 72,
      durationMinutes: 60,
      consultationFeeCents: 20_000,
      currency: "USD",
      timezoneMismatchHours: 2,
      notes: "Initial architecture consultation",
    },
    attendeeHistory: {
      priorBookingsCount: 4,
      priorNoShowsCount: 1,
      priorLateCancellationsCount: 1,
      accountAgeDays: 90,
      verifiedPaymentMethod: false,
      domainTrustTier: "NEUTRAL",
    },
    ...overrides,
  };
}

function createTestHarness(scoringPool?: ScoringPoolClient): {
  readonly deps: PaymentGatedControllerDeps;
  readonly adapter: PaymentGatedAdapter;
  readonly repository: SqlPaymentGatedRepository;
  readonly service: PaymentGatedConsultationsNoShowService;
  readonly events: DomainEventEnvelope[];
  readonly authConfig: AlcalenAuthConfig;
} {
  const events: DomainEventEnvelope[] = [];
  const repository = new SqlPaymentGatedRepository();
  const adapter = new PaymentGatedAdapter(scoringPool);
  const service = new PaymentGatedConsultationsNoShowService({
    repository,
    adapter,
    eventPublisher: (ev) => {
      events.push(ev);
    },
  });
  const authConfig: AlcalenAuthConfig = {
    signingSecret: SIGNING_SECRET,
  };
  const deps: PaymentGatedControllerDeps = {
    service,
    authConfig,
    webhookSecret: WEBHOOK_SECRET,
  };
  return { deps, adapter, repository, service, events, authConfig };
}

function bearerHeaders(
  tenantId: string,
  roles: readonly ("admin" | "operator" | "member" | "auditor" | "service")[] = ["operator"],
  extra?: Record<string, string>
): Record<string, string> {
  const token = issueAlcalenBearerToken(
    {
      sub: `user-${tenantId}`,
      tenantId,
      roles,
    },
    SIGNING_SECRET
  );
  return {
    authorization: `Bearer ${token}`,
    ...(extra ?? {}),
  };
}

describe("R18-F04 Payment-Gated Consultations & No-Show", () => {
  it("scores no-show risk with calibrated pool, calculates deposit hold, emits v1 event, and streams progress", async () => {
    const pool: ScoringPoolClient = {
      scoreConsultation: async () => ({
        calibratedRiskScore: 55,
        modelConfidence: 0.91,
        modelVersion: "cal-noshow-v2.4",
      }),
    };
    const { deps, service, events } = createTestHarness(pool);
    const request = buildValidRequest();

    const response = await handlePaymentGatedRequest(
      {
        method: "POST",
        headers: bearerHeaders("tenant-alpha", ["operator"]),
        body: request,
      },
      deps
    );

    expect(response.status).toBe(201);
    expect(response.headers["Cache-Control"]).toBe("no-store");

    const body = response.body as {
      data: PaymentGatedState;
      idempotentReplay: boolean;
      event: DomainEventEnvelope;
    };
    expect(body.idempotentReplay).toBe(false);
    expect(body.data.tenantId).toBe("tenant-alpha");
    expect(body.data.status).toBe("HOLD_REQUIRED");
    expect(body.data.holdAmountCents).toBe(6000);
    expect(body.data.auditChecksum).toMatch(/^[0-9a-f]{64}$/);
    expect(body.data.payloadJson.assessment.scoringMode).toBe("CALIBRATED_POOL");
    expect(body.data.payloadJson.assessment.confidenceScore).toBe(0.91);
    expect(body.data.payloadJson.assessment.rationaleSpans.length).toBeGreaterThanOrEqual(2);
    expect(events).toHaveLength(1);
    expect(events[0]?.eventType).toBe(PAYMENT_GATED_EVENT_TYPE);

    const streamedStages: string[] = [];
    const stream = service.streamEvaluateConsultation(
      "tenant-alpha",
      buildValidRequest({ idempotencyKey: "idem-stream-2026-0002" })
    );
    for await (const progressEvent of stream) {
      streamedStages.push(progressEvent.stage);
    }
    expect(streamedStages).toEqual([
      "VALIDATED",
      "IDEMPOTENCY_CHECKED",
      "SCORING_COMPLETED",
      "PERSISTED",
      "EVENT_EMITTED",
    ]);
  });

  it("replays idempotent POST requests without duplicating state or ledger entries", async () => {
    const { deps, repository } = createTestHarness();
    const request = buildValidRequest({ idempotencyKey: "idem-replay-key-0001" });

    const first = await handlePaymentGatedRequest(
      {
        method: "POST",
        headers: bearerHeaders("tenant-alpha", ["operator"], {
          "Idempotency-Key": "idem-replay-key-0001",
        }),
        body: request,
      },
      deps
    );
    expect(first.status).toBe(201);
    const firstState = (first.body as { data: PaymentGatedState }).data;

    const second = await handlePaymentGatedRequest(
      {
        method: "POST",
        headers: bearerHeaders("tenant-alpha", ["operator"], {
          "Idempotency-Key": "idem-replay-key-0001",
        }),
        body: request,
      },
      deps
    );
    expect(second.status).toBe(200);
    const secondBody = second.body as { data: PaymentGatedState; idempotentReplay: boolean };
    expect(secondBody.idempotentReplay).toBe(true);
    expect(secondBody.data.id).toBe(firstState.id);
    expect(secondBody.data.auditChecksum).toBe(firstState.auditChecksum);

    const ledger = await repository.listLedgerEntries("tenant-alpha", firstState.id);
    expect(ledger).toHaveLength(1);
  });

  it("verifies signed HMAC-SHA256 webhook callbacks with timingSafeEqual and rejects invalid signatures", async () => {
    const { deps } = createTestHarness();
    const created = await handlePaymentGatedRequest(
      {
        method: "POST",
        headers: bearerHeaders("tenant-alpha", ["operator"]),
        body: buildValidRequest({ idempotencyKey: "idem-webhook-0001" }),
      },
      deps
    );
    const state = (created.body as { data: PaymentGatedState }).data;

    const webhookPayload = JSON.stringify({
      schemaVersion: "1.0",
      eventId: "wh_evt_2026_0001",
      stateId: state.id,
      eventType: "payment_hold.authorized",
      amountCents: state.holdAmountCents,
      currency: "USD",
      occurredAtIso: "2026-12-18T18:00:00Z",
      providerReference: "pi_stripe_auth_99",
    });

    const invalidSigResp = await handlePaymentGatedRequest(
      {
        method: "POST",
        path: WEBHOOK_ROUTE,
        headers: bearerHeaders("tenant-alpha", ["service"], {
          "x-alcalen-webhook-signature":
            "sha256=0000000000000000000000000000000000000000000000000000000000000000",
        }),
        rawBody: webhookPayload,
      },
      deps
    );
    expect(invalidSigResp.status).toBe(401);
    expect((invalidSigResp.body as { error: { code: string } }).error.code).toBe("INVALID_WEBHOOK_SIGNATURE");

    const validSignature = computeWebhookSignature(webhookPayload, WEBHOOK_SECRET);
    const validResp = await handlePaymentGatedRequest(
      {
        method: "POST",
        path: WEBHOOK_ROUTE,
        headers: bearerHeaders("tenant-alpha", ["service"], {
          "x-alcalen-webhook-signature": validSignature,
        }),
        rawBody: webhookPayload,
      },
      deps
    );
    expect(validResp.status).toBe(200);
    const updatedState = (validResp.body as { data: PaymentGatedState }).data;
    expect(updatedState.status).toBe("HOLD_AUTHORIZED");
    expect(updatedState.version).toBe(2);
    expect(updatedState.auditChecksum).not.toBe(state.auditChecksum);
  });

  it("isolates degraded-mode deterministic fallback (<35ms) per tenant using Set<string>", async () => {
    const flakyPool: ScoringPoolClient = {
      scoreConsultation: async (tenantId) => {
        if (tenantId === "tenant-degraded") {
          throw new Error("Scoring pool circuit open");
        }
        return {
          calibratedRiskScore: 42,
          modelConfidence: 0.93,
          modelVersion: "cal-noshow-v2.4",
        };
      },
    };

    const { deps, adapter } = createTestHarness(flakyPool);

    const degradedResp = await handlePaymentGatedRequest(
      {
        method: "POST",
        headers: bearerHeaders("tenant-degraded", ["operator"]),
        body: buildValidRequest({ idempotencyKey: "idem-degraded-0001" }),
      },
      deps
    );
    expect(degradedResp.status).toBe(201);
    const degradedState = (degradedResp.body as { data: PaymentGatedState }).data;
    expect(degradedState.status).toBe("DEGRADED_FALLBACK");
    expect(degradedState.payloadJson.assessment.scoringMode).toBe("DETERMINISTIC_FALLBACK");
    expect(degradedState.payloadJson.assessment.degradedFallback).toBe(true);
    expect(degradedState.payloadJson.assessment.latencyMs).toBeLessThan(35);
    expect(adapter.isTenantDegraded("tenant-degraded")).toBe(true);
    expect(adapter.isTenantDegraded("tenant-healthy")).toBe(false);

    const healthyResp = await handlePaymentGatedRequest(
      {
        method: "POST",
        headers: bearerHeaders("tenant-healthy", ["operator"]),
        body: buildValidRequest({ idempotencyKey: "idem-healthy-0001" }),
      },
      deps
    );
    expect(healthyResp.status).toBe(201);
    const healthyState = (healthyResp.body as { data: PaymentGatedState }).data;
    expect(healthyState.status).toBe("HOLD_REQUIRED");
    expect(healthyState.payloadJson.assessment.scoringMode).toBe("CALIBRATED_POOL");
    expect(healthyState.payloadJson.assessment.degradedFallback).toBe(false);
  });

  it("rejects missing and spoofed authentication headers with 401", async () => {
    const { deps } = createTestHarness();

    const missingAuth = await handlePaymentGatedRequest(
      {
        method: "GET",
        headers: {},
      },
      deps
    );
    expect(missingAuth.status).toBe(401);
    expect(missingAuth.headers["Cache-Control"]).toBe("no-store");

    const spoofedAuth = await handlePaymentGatedRequest(
      {
        method: "POST",
        headers: {
          "x-actor-id": "spoofed-admin",
          "x-actor-roles": "admin",
        },
        body: buildValidRequest(),
      },
      deps
    );
    expect(spoofedAuth.status).toBe(401);
    expect((spoofedAuth.body as { error: { code: string } }).error.code).toBe("SPOOFED_IDENTITY_REJECTED");
  });

  it("rejects cross-tenant IDOR and forbidden roles with 403", async () => {
    const { deps } = createTestHarness();

    const crossTenantResp = await handlePaymentGatedRequest(
      {
        method: "GET",
        headers: bearerHeaders("tenant-alpha", ["operator"]),
        query: { tenantId: "tenant-beta" },
      },
      deps
    );
    expect(crossTenantResp.status).toBe(403);
    expect((crossTenantResp.body as { error: { code: string } }).error.code).toBe("TENANT_MISMATCH");

    const forbiddenRoleResp = await handlePaymentGatedRequest(
      {
        method: "POST",
        headers: bearerHeaders("tenant-alpha", ["member"]),
        body: buildValidRequest({ idempotencyKey: "idem-forbidden-0001" }),
      },
      deps
    );
    expect(forbiddenRoleResp.status).toBe(403);
    expect((forbiddenRoleResp.body as { error: { code: string } }).error.code).toBe("FORBIDDEN_ROLE");
  });

  it("rejects invalid schema payloads with 400", async () => {
    const { deps } = createTestHarness();

    const invalidResp = await handlePaymentGatedRequest(
      {
        method: "POST",
        headers: bearerHeaders("tenant-alpha", ["operator"]),
        body: {
          schemaVersion: "1.0",
          idempotencyKey: "short",
          consultation: {
            bookingId: "bk_bad",
            attendeeId: "att_bad",
            consultationType: "audit",
            scheduledStartIso: "not-a-date",
            leadTimeHours: -5,
            durationMinutes: 30,
            consultationFeeCents: -100,
            currency: "us",
            timezoneMismatchHours: 0,
          },
          attendeeHistory: {
            priorBookingsCount: 1,
            priorNoShowsCount: 5,
            priorLateCancellationsCount: 0,
            accountAgeDays: 10,
            verifiedPaymentMethod: true,
            domainTrustTier: "NEUTRAL",
          },
        },
      },
      deps
    );
    expect(invalidResp.status).toBe(400);
    expect((invalidResp.body as { error: { code: string } }).error.code).toBe("INVALID_SCHEMA");
  });

  it("enforces optimistic locking (409 conflict) and supports GET/PATCH/DELETE lifecycle", async () => {
    const { deps, repository } = createTestHarness();

    const created = await handlePaymentGatedRequest(
      {
        method: "POST",
        headers: bearerHeaders("tenant-alpha", ["admin"]),
        body: buildValidRequest({ idempotencyKey: "idem-lifecycle-0001" }),
      },
      deps
    );
    expect(created.status).toBe(201);
    const state = (created.body as { data: PaymentGatedState }).data;

    const patchOk = await handlePaymentGatedRequest(
      {
        method: "PATCH",
        headers: bearerHeaders("tenant-alpha", ["admin"]),
        query: { id: state.id },
        body: {
          expectedVersion: 1,
          action: "AUTHORIZE_HOLD",
          providerReference: "pi_auth_001",
        },
      },
      deps
    );
    expect(patchOk.status).toBe(200);
    expect((patchOk.body as { data: PaymentGatedState }).data.version).toBe(2);

    const patchConflict = await handlePaymentGatedRequest(
      {
        method: "PATCH",
        headers: bearerHeaders("tenant-alpha", ["admin"]),
        query: { id: state.id },
        body: {
          expectedVersion: 1,
          action: "CAPTURE_HOLD",
        },
      },
      deps
    );
    expect(patchConflict.status).toBe(409);
    expect((patchConflict.body as { error: { code: string } }).error.code).toBe("OPTIMISTIC_LOCK_CONFLICT");

    const getResp = await handlePaymentGatedRequest(
      {
        method: "GET",
        headers: bearerHeaders("tenant-alpha", ["auditor"]),
        query: { id: state.id },
      },
      deps
    );
    expect(getResp.status).toBe(200);
    expect((getResp.body as { ledger: unknown[] }).ledger).toHaveLength(2);

    const delResp = await handlePaymentGatedRequest(
      {
        method: "DELETE",
        headers: bearerHeaders("tenant-alpha", ["admin"]),
        query: { id: state.id },
      },
      deps
    );
    expect(delResp.status).toBe(200);

    const ledgerAfterDelete = await repository.listLedgerEntries("tenant-alpha", state.id);
    expect(ledgerAfterDelete).toHaveLength(0);
  });
});
