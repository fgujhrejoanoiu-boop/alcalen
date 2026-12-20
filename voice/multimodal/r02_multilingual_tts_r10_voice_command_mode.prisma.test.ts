import { describe, expect, it } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { createDbAlcalenAuthResolver } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateRow,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  computeVadChunkPlan,
  createR02VoiceTtsPrismaRouteHandlers,
  type R02VoiceTtsPrismaDeps,
} from "./r02_voice_tts_prisma_repository";

const SECRET = "alcalen-f29-voice-tts-signing-secret-2026-prod";
const BASE_URL = "https://app.alcalen.test/api/v2/alcalen/r02-multilingual-tts-r10-voice-command-mode";

function createVoiceTtsHarness() {
  const rows: AlcalenStateRow[] = [];
  const ledger: AlcalenUsageLedgerRow[] = [];

  const delegate = {
    async create({ data }: { data: Omit<AlcalenStateRow, "deletedAt" | "createdAt" | "updatedAt"> }) {
      const row: AlcalenStateRow = { ...data, deletedAt: null, createdAt: new Date(), updatedAt: new Date() };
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
      for (const r of rows) {
        if (
          r.id === where.id &&
          r.tenantId === where.tenantId &&
          (where.version === undefined || r.version === where.version) &&
          (where.deletedAt !== null || r.deletedAt === null)
        ) {
          Object.assign(r, data, { updatedAt: new Date() });
          count += 1;
        }
      }
      return { count };
    },
    async deleteMany({ where }: { where: { id?: string; tenantId: string } }) {
      const before = rows.length;
      const keep = rows.filter(
        (r) => !(r.tenantId === where.tenantId && (where.id === undefined || r.id === where.id))
      );
      rows.length = 0;
      rows.push(...keep);
      return { count: before - keep.length };
    },
  };

  const prisma = {
    alcalenAudioMediaSessionF29: delegate,
    alcalenUsageLedger: {
      async create({ data }: { data: Omit<AlcalenUsageLedgerRow, "createdAt"> }) {
        const entry: AlcalenUsageLedgerRow = { ...data, createdAt: new Date() };
        ledger.push(entry);
        return entry;
      },
      async findMany({ where }: { where: { tenantId: string } }) {
        return ledger.filter((e) => e.tenantId === where.tenantId);
      },
    },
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
  };

  const deps: R02VoiceTtsPrismaDeps = {
    prisma,
    resolveAuth: createDbAlcalenAuthResolver({ prisma, signingSecret: SECRET }),
    signingSecret: SECRET,
  };
  return { handlers: createR02VoiceTtsPrismaRouteHandlers(deps), ledger };
}

function bearer(tenantId: string, roles: ("admin" | "operator" | "auditor")[]) {
  const nowSec = Math.floor(Date.now() / 1000);
  const token = issueAlcalenBearerToken(
    { sub: `usr-f29-${tenantId}`, tenantId, roles, iat: nowSec, exp: nowSec + 3600 },
    SECRET
  );
  return { authorization: `Bearer ${token}` };
}

describe("R18-F29 R02 Multilingual TTS & R10 Voice Command Mode Prisma Route Suite", () => {
  it("runs POST/idempotency/GET/PATCH/DELETE lifecycle with Silero VAD chunking, <220ms TTFA SLA, and 409 lock", async () => {
    const { handlers, ledger } = createVoiceTtsHarness();

    const plan = computeVadChunkPlan({
      transcript: "Reschedule my architecture review to tomorrow at ten",
      codec: "opus",
      sampleRateHz: 24000,
      vadThreshold: 0.6,
      frameDurationMs: 20,
    });
    expect(plan.samplesPerFrame).toBe(480);
    expect(plan.streamingChunkCount).toBeGreaterThan(0);
    expect(plan.endpointSilenceMs).toBe(500);

    const requestBody = {
      sessionId: "vs-2026-001",
      locale: "es-ES",
      voiceProfile: "alcalen-neural-sofia-v2",
      voiceCommandIntent: "reschedule",
      transcript: "Reschedule my architecture review to tomorrow at ten",
      codec: "opus",
      sampleRateHz: 24000,
      vadThreshold: 0.6,
      frameDurationMs: 20,
      ttfaMs: 148,
      pipelineNodes: ["vad", "tts", "stream"],
      pipelineEdges: [
        { from: "vad", to: "tts" },
        { from: "tts", to: "stream" },
      ],
    };

    const createRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...bearer("tenant-voice-1", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f29-idem-voice-1",
        },
        body: JSON.stringify(requestBody),
      })
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      data: { id: string; version: number; payloadJson: string };
    };
    const payload = JSON.parse(created.data.payloadJson) as {
      contractVersion: string;
      codec: string;
      sampleRateHz: number;
      slaTargetTtfaMs: number;
      slaCompliant: boolean;
      audioSessionDigest: string;
      streamingChunkCount: number;
      contentAddressableUri: string;
    };
    expect(payload.contractVersion).toBe("contracts.audio.tts.http.v1");
    expect(payload.codec).toBe("opus");
    expect(payload.sampleRateHz).toBe(24000);
    expect(payload.slaTargetTtfaMs).toBe(220);
    expect(payload.slaCompliant).toBe(true);
    expect(payload.streamingChunkCount).toBe(plan.streamingChunkCount);
    expect(payload.audioSessionDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(payload.contentAddressableUri).toBe(`audio://sha256/${payload.audioSessionDigest}.opus`);

    const replayRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...bearer("tenant-voice-1", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f29-idem-voice-1",
        },
        body: JSON.stringify(requestBody),
      })
    );
    expect(replayRes.status).toBe(200);
    const replayed = (await replayRes.json()) as { data: { id: string } };
    expect(replayed.data.id).toBe(created.data.id);

    const slowRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...bearer("tenant-voice-1", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f29-idem-voice-slow",
        },
        body: JSON.stringify({
          ...requestBody,
          sessionId: "vs-2026-002",
          codec: "pcm16",
          sampleRateHz: 16000,
          ttfaMs: 260,
        }),
      })
    );
    expect(slowRes.status).toBe(201);
    const slowJson = (await slowRes.json()) as { data: { payloadJson: string } };
    const slowPayload = JSON.parse(slowJson.data.payloadJson) as { slaCompliant: boolean };
    expect(slowPayload.slaCompliant).toBe(false);

    const listRes = await handlers.GET(
      new Request(BASE_URL, { headers: bearer("tenant-voice-1", ["auditor"]) })
    );
    expect(listRes.status).toBe(200);
    const listed = (await listRes.json()) as { data: { id: string }[] };
    expect(listed.data.length).toBe(2);

    const conflictRes = await handlers.PATCH(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { ...bearer("tenant-voice-1", ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({ id: created.data.id, expectedVersion: 99, status: "COMPLETED" }),
      })
    );
    expect(conflictRes.status).toBe(409);

    const patchRes = await handlers.PATCH(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { ...bearer("tenant-voice-1", ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({
          id: created.data.id,
          expectedVersion: created.data.version,
          status: "STREAMING",
          ttfaMs: 132,
        }),
      })
    );
    expect(patchRes.status).toBe(200);

    const delRes = await handlers.DELETE(
      new Request(`${BASE_URL}?id=${created.data.id}`, {
        method: "DELETE",
        headers: bearer("tenant-voice-1", ["admin"]),
      })
    );
    expect(delRes.status).toBe(200);
    expect(ledger.length).toBeGreaterThanOrEqual(1);
  });

  it("enforces fail-closed 401/403, cross-tenant IDOR isolation, VAD validation, and 400 DAG cycle rejection", async () => {
    const { handlers } = createVoiceTtsHarness();

    const unauth = await handlers.GET(new Request(BASE_URL));
    expect(unauth.status).toBe(401);

    const forbiddenPost = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { ...bearer("tenant-a", ["auditor"]), "content-type": "application/json" },
        body: JSON.stringify({
          sessionId: "vs-a",
          transcript: "Read my agenda",
        }),
      })
    );
    expect(forbiddenPost.status).toBe(403);

    const invalidVad = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { ...bearer("tenant-a", ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({
          sessionId: "vs-vad-bad",
          transcript: "Threshold out of range",
          vadThreshold: 0.99,
        }),
      })
    );
    expect(invalidVad.status).toBe(400);

    const createdRes = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: {
          ...bearer("tenant-a", ["operator"]),
          "content-type": "application/json",
          "idempotency-key": "f29-tenant-a-session",
        },
        body: JSON.stringify({
          sessionId: "vs-tenant-a",
          transcript: "Book a slot on Friday",
          voiceCommandIntent: "book_slot",
        }),
      })
    );
    expect(createdRes.status).toBe(201);
    const created = (await createdRes.json()) as { data: { id: string; version: number } };

    const crossTenantGet = await handlers.GET(
      new Request(BASE_URL, { headers: bearer("tenant-b", ["admin"]) })
    );
    expect(crossTenantGet.status).toBe(200);
    const crossList = (await crossTenantGet.json()) as { data: { id: string }[] };
    expect(crossList.data).toHaveLength(0);

    const crossTenantPatch = await handlers.PATCH(
      new Request(BASE_URL, {
        method: "PATCH",
        headers: { ...bearer("tenant-b", ["admin"]), "content-type": "application/json" },
        body: JSON.stringify({
          id: created.data.id,
          expectedVersion: created.data.version,
          status: "DEGRADED_FALLBACK",
        }),
      })
    );
    expect(crossTenantPatch.status).toBe(404);

    const crossTenantDelete = await handlers.DELETE(
      new Request(`${BASE_URL}?id=${created.data.id}`, {
        method: "DELETE",
        headers: bearer("tenant-b", ["admin"]),
      })
    );
    expect(crossTenantDelete.status).toBe(404);

    const cyclicDag = await handlers.POST(
      new Request(BASE_URL, {
        method: "POST",
        headers: { ...bearer("tenant-a", ["operator"]), "content-type": "application/json" },
        body: JSON.stringify({
          sessionId: "vs-cycle",
          transcript: "Summarize today",
          voiceCommandIntent: "summarize",
          pipelineNodes: ["vad", "tts"],
          pipelineEdges: [
            { from: "vad", to: "tts" },
            { from: "tts", to: "vad" },
          ],
        }),
      })
    );
    expect(cyclicDag.status).toBe(400);
  });
});
