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
import {
  createPostMeetingOutcomeCapturePrismaRouteHandlers,
  verifyOutcomeWebhookSignature,
} from "./post_meeting_outcome_capture_prisma_repository";

const SIGNING_SECRET = "alcalen_f77_test_secret_32_bytes_minimum_length";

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

  const handlers = createPostMeetingOutcomeCapturePrismaRouteHandlers({
    prisma: { alcalenOutcomeCaptureF77: delegate, alcalenUsageLedger: usageLedger },
    resolveAuth,
    signingSecret: SIGNING_SECRET,
  });

  return { handlers, ledger };
}

describe("R18-F77 Post-Meeting R10/R04 Outcome Capture Prisma Route", () => {
  it("executes full CRUD, computes HMAC digest/signature, handles idempotency replay, optimistic lock 409, and records 3 ledger entries", async () => {
    const { handlers, ledger } = createTestDeps();
    const token = issueAlcalenBearerToken(
      { sub: "usr-77", tenantId: "tenant-77", roles: ["admin"] },
      SIGNING_SECRET
    );
    const body = {
      bookingId: "bkg-77001",
      r10RecapId: "r10-recap-01",
      r26DealId: "r26-deal-42",
      r04TranscriptAvailable: true,
      recordingConsentVerified: true,
      autoDispositionTag: "QUALIFIED",
      autoLoggedRatePct: 92,
      crmWebhookUrl: "https://crm.example.com/webhooks/outcomes",
    };

    const createRes = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/post-meeting-outcome-capture", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "idem-f77-001",
        },
        body: JSON.stringify(body),
      })
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { data: AlcalenStateRow };
    const payload = JSON.parse(created.data.payloadJson) as Record<string, unknown>;
    expect(payload.featureId).toBe("R18-F77");
    expect(payload.contractVersion).toBe("internal.core.v1");
    expect(payload.fallbackEmailTriggered).toBe(false);
    expect(payload.autoLogSlaMet).toBe(true);
    const expectedSignature = createHmac("sha256", SIGNING_SECRET)
      .update(String(payload.outcomeDigest))
      .digest("hex");
    expect(payload.webhookSignature).toBe(expectedSignature);
    expect(
      verifyOutcomeWebhookSignature(
        String(payload.outcomeDigest),
        String(payload.webhookSignature),
        SIGNING_SECRET
      )
    ).toBe(true);
    expect(ledger).toHaveLength(1);

    const replayRes = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/post-meeting-outcome-capture", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "idem-f77-001",
        },
        body: JSON.stringify(body),
      })
    );
    expect(replayRes.status).toBe(200);
    expect(ledger).toHaveLength(1);

    const listRes = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/post-meeting-outcome-capture", {
        headers: { Authorization: `Bearer ${token}` },
      })
    );
    expect(listRes.status).toBe(200);
    const listed = (await listRes.json()) as { data: AlcalenStateRow[] };
    expect(listed.data).toHaveLength(1);

    const patchRes = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/post-meeting-outcome-capture", {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ id: created.data.id, expectedVersion: 1, status: "ACTIVE" }),
      })
    );
    expect(patchRes.status).toBe(200);

    const staleRes = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/post-meeting-outcome-capture", {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ id: created.data.id, expectedVersion: 1, status: "REVOKED" }),
      })
    );
    expect(staleRes.status).toBe(409);

    const delRes = await handlers.DELETE(
      new Request(`https://alcalen.test/api/v2/alcalen/post-meeting-outcome-capture?id=${created.data.id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      })
    );
    expect(delRes.status).toBe(200);
    expect(ledger).toHaveLength(3);
  });

  it("fails closed with 403 when recordingConsentVerified is false and rejects unsafe webhook URLs", async () => {
    const { handlers, ledger } = createTestDeps();
    const token = issueAlcalenBearerToken(
      { sub: "usr-77", tenantId: "tenant-77", roles: ["admin"] },
      SIGNING_SECRET
    );

    const noConsentRes = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/post-meeting-outcome-capture", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          bookingId: "bkg-77002",
          r10RecapId: "r10-recap-02",
          r26DealId: "r26-deal-43",
          r04TranscriptAvailable: true,
          recordingConsentVerified: false,
          autoDispositionTag: "FOLLOW_UP",
          autoLoggedRatePct: 88,
        }),
      })
    );
    expect(noConsentRes.status).toBe(403);
    const noConsentBody = (await noConsentRes.json()) as { error?: { code?: string }; code?: string };
    expect(noConsentBody.error?.code ?? noConsentBody.code).toBe("RECORDING_CONSENT_REQUIRED");
    expect(ledger).toHaveLength(0);

    const unsafeUrlRes = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/post-meeting-outcome-capture", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          bookingId: "bkg-77003",
          r10RecapId: "r10-recap-03",
          r26DealId: "r26-deal-44",
          r04TranscriptAvailable: false,
          recordingConsentVerified: true,
          autoDispositionTag: "NO_SHOW",
          autoLoggedRatePct: 70,
          crmWebhookUrl: "https://127.0.0.1/internal-hook",
        }),
      })
    );
    expect(unsafeUrlRes.status).toBe(400);
    const unsafeBody = (await unsafeUrlRes.json()) as { error?: { code?: string }; code?: string };
    expect(unsafeBody.error?.code ?? unsafeBody.code).toBe("UNSAFE_WEBHOOK_URL");
  });

  it("triggers fallback email when transcript is unavailable and enforces auth, IDOR, and DAG cycle guards", async () => {
    const { handlers } = createTestDeps();
    const unauth = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/post-meeting-outcome-capture")
    );
    expect(unauth.status).toBe(401);

    const token = issueAlcalenBearerToken(
      { sub: "usr-77", tenantId: "tenant-77", roles: ["admin"] },
      SIGNING_SECRET
    );
    const idor = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/post-meeting-outcome-capture?tenantId=tenant-other", {
        headers: { Authorization: `Bearer ${token}` },
      })
    );
    expect(idor.status).toBe(403);

    const fallbackRes = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/post-meeting-outcome-capture", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          bookingId: "bkg-77004",
          r10RecapId: "r10-recap-04",
          r26DealId: "r26-deal-45",
          r04TranscriptAvailable: false,
          recordingConsentVerified: true,
          autoDispositionTag: "FOLLOW_UP",
          autoLoggedRatePct: 75,
        }),
      })
    );
    expect(fallbackRes.status).toBe(201);
    const fallbackCreated = (await fallbackRes.json()) as { data: AlcalenStateRow };
    const fallbackPayload = JSON.parse(fallbackCreated.data.payloadJson) as Record<string, unknown>;
    expect(fallbackPayload.fallbackEmailRequired).toBe(true);
    expect(fallbackPayload.fallbackEmailTriggered).toBe(false);
    expect(fallbackPayload.autoLogSlaMet).toBe(false);

    const cycleRes = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/post-meeting-outcome-capture", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          bookingId: "bkg-77005",
          r10RecapId: "r10-recap-05",
          r26DealId: "r26-deal-46",
          r04TranscriptAvailable: true,
          recordingConsentVerified: true,
          autoDispositionTag: "CLOSED_WON",
          autoLoggedRatePct: 95,
          outcomeNodes: ["nA", "nB"],
          outcomeEdges: [
            { from: "nA", to: "nB" },
            { from: "nB", to: "nA" },
          ],
        }),
      })
    );
    expect(cycleRes.status).toBe(400);
  });
});
