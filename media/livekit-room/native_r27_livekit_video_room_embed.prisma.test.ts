import { describe, expect, it } from "vitest";
import { issueAlcalenBearerToken } from "../../apps/api/v2/src/modules/alcalen/alcalen-auth";
import { createDbAlcalenAuthResolver } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import type {
  AlcalenStateRow,
  AlcalenUsageLedgerRow,
} from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-types";
import {
  createLiveKitVideoRoomPrismaRouteHandlers,
  type LiveKitVideoRoomPrismaDeps,
  mintLiveKitRoomPlan,
} from "./livekit_video_room_prisma_repository";

const SECRET = "alcalen-f50-livekit-video-room-secret-2026-prod";

function createLiveKitHarness() {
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
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        if (rows[i].tenantId === where.tenantId && (where.id === undefined || rows[i].id === where.id)) {
          rows.splice(i, 1);
        }
      }
      return { count: before - rows.length };
    },
  };
  const ledgerDelegate = {
    async create({ data }: { data: Omit<AlcalenUsageLedgerRow, "createdAt"> }) {
      const row: AlcalenUsageLedgerRow = { ...data, createdAt: new Date() };
      ledger.push(row);
      return row;
    },
    async findMany({ where }: { where: { tenantId: string; featureId?: string } }) {
      return ledger.filter(
        (l) =>
          l.tenantId === where.tenantId && (where.featureId === undefined || l.featureId === where.featureId)
      );
    },
  };
  const authPrisma = {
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
  const deps: LiveKitVideoRoomPrismaDeps = {
    prisma: {
      alcalenLiveKitVideoRoomF50: delegate,
      alcalenUsageLedger: ledgerDelegate,
    },
    resolveAuth: createDbAlcalenAuthResolver({ prisma: authPrisma, signingSecret: SECRET }),
    signingSecret: SECRET,
  };
  return { handlers: createLiveKitVideoRoomPrismaRouteHandlers(deps), rows, ledger };
}

describe("R18-F50 Native R27 LiveKit Video Room Embed Prisma Route Handlers", () => {
  it("mints native R27 LiveKit room with SIP dial-in, E2EE, <200ms SLA, idempotency, PATCH 409 lock, and DELETE", async () => {
    const plan = mintLiveKitRoomPlan({
      bookingId: "bk-50-001",
      roomName: "exec-briefing-q4",
      e2eeEnabled: true,
      sipDialInEnabled: true,
      r10TranscriptionEnabled: true,
      r04RecordingConsent: true,
      r27Healthy: true,
      fallbackProvider: "google_meet",
      roomMintLatencyMs: 68,
    });
    expect(plan.activeProvider).toBe("livekit_r27");
    expect(plan.fallbackActivated).toBe(false);
    expect(plan.sipDialInActive).toBe(true);
    expect(plan.transcriptionActive).toBe(true);
    expect(plan.slaCompliant).toBe(true);
    expect(plan.roomConfigDigest).toHaveLength(64);

    const { handlers, ledger } = createLiveKitHarness();
    const token = issueAlcalenBearerToken(
      { sub: "admin-50", tenantId: "tenant-lk-50", roles: ["admin"] },
      SECRET
    );
    const headers = {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "idempotency-key": "lk-50-key-1",
    };

    const payload = {
      bookingId: "bk-50-001",
      roomName: "exec-briefing-q4",
      e2eeEnabled: true,
      sipDialInEnabled: true,
      r10TranscriptionEnabled: true,
      r04RecordingConsent: true,
      r27Healthy: true,
      fallbackProvider: "google_meet",
      roomMintLatencyMs: 68,
      mediaNodes: ["booking", "r27_room", "sip_bridge"],
      mediaEdges: [
        { from: "booking", to: "r27_room" },
        { from: "r27_room", to: "sip_bridge" },
      ],
    };

    const res1 = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/livekit-video-room", {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
      })
    );
    expect(res1.status).toBe(201);
    expect(res1.headers.get("cache-control")).toBe("no-store");
    const body1 = (await res1.json()) as { data: { id: string; payloadJson: string } };
    const parsed1 = JSON.parse(body1.data.payloadJson) as {
      activeProvider: string;
      fallbackActivated: boolean;
      e2eeEnabled: boolean;
      sipDialInActive: boolean;
      sipUri: string | null;
      transcriptionActive: boolean;
      slaCompliant: boolean;
      roomConfigDigest: string;
      joinTokenAttestation: string;
    };
    expect(parsed1.activeProvider).toBe("livekit_r27");
    expect(parsed1.fallbackActivated).toBe(false);
    expect(parsed1.e2eeEnabled).toBe(true);
    expect(parsed1.sipDialInActive).toBe(true);
    expect(parsed1.sipUri).toBe("sip:exec-briefing-q4@r27.sip.alcalen.internal");
    expect(parsed1.transcriptionActive).toBe(true);
    expect(parsed1.slaCompliant).toBe(true);
    expect(parsed1.roomConfigDigest).toHaveLength(64);
    expect(parsed1.joinTokenAttestation).toHaveLength(64);
    expect(ledger.length).toBeGreaterThan(0);

    const replay = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/livekit-video-room", {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
      })
    );
    expect(replay.status).toBe(200);

    const patchOk = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/livekit-video-room", {
        method: "PATCH",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          id: body1.data.id,
          expectedVersion: 1,
          status: "PAUSED",
          r04RecordingConsent: false,
        }),
      })
    );
    expect(patchOk.status).toBe(200);

    const patchConflict = await handlers.PATCH(
      new Request("https://alcalen.test/api/v2/alcalen/livekit-video-room", {
        method: "PATCH",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ id: body1.data.id, expectedVersion: 1, status: "ENDED" }),
      })
    );
    expect(patchConflict.status).toBe(409);

    const delRes = await handlers.DELETE(
      new Request(`https://alcalen.test/api/v2/alcalen/livekit-video-room?id=${body1.data.id}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${token}` },
      })
    );
    expect(delRes.status).toBe(200);
  });

  it("activates google_meet or zoom fallback when R27 is unhealthy and flags SLA breach >= 200ms", async () => {
    const { handlers } = createLiveKitHarness();
    const token = issueAlcalenBearerToken(
      { sub: "operator-50", tenantId: "tenant-lk-50", roles: ["operator"] },
      SECRET
    );

    const fallbackMeet = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/native-r27-livekit-video-room-embed", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          "idempotency-key": "lk-50-fallback-meet",
        },
        body: JSON.stringify({
          bookingId: "bk-50-outage-1",
          roomName: "support-triage-1",
          e2eeEnabled: false,
          sipDialInEnabled: true,
          r10TranscriptionEnabled: true,
          r04RecordingConsent: false,
          r27Healthy: false,
          fallbackProvider: "google_meet",
          roomMintLatencyMs: 240,
        }),
      })
    );
    expect(fallbackMeet.status).toBe(201);
    const meetBody = (await fallbackMeet.json()) as { data: { payloadJson: string } };
    const meetParsed = JSON.parse(meetBody.data.payloadJson) as {
      activeProvider: string;
      fallbackActivated: boolean;
      sipDialInActive: boolean;
      sipUri: string | null;
      transcriptionActive: boolean;
      slaCompliant: boolean;
    };
    expect(meetParsed.activeProvider).toBe("google_meet");
    expect(meetParsed.fallbackActivated).toBe(true);
    expect(meetParsed.sipDialInActive).toBe(false);
    expect(meetParsed.sipUri).toBeNull();
    expect(meetParsed.transcriptionActive).toBe(false);
    expect(meetParsed.slaCompliant).toBe(false);

    const fallbackZoom = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/native-r27-livekit-video-room-embed", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          "idempotency-key": "lk-50-fallback-zoom",
        },
        body: JSON.stringify({
          bookingId: "bk-50-outage-2",
          roomName: "sales-demo-2",
          e2eeEnabled: true,
          sipDialInEnabled: true,
          r27Healthy: false,
          fallbackProvider: "zoom",
          roomMintLatencyMs: 120,
        }),
      })
    );
    expect(fallbackZoom.status).toBe(201);
    const zoomBody = (await fallbackZoom.json()) as { data: { payloadJson: string } };
    const zoomParsed = JSON.parse(zoomBody.data.payloadJson) as {
      activeProvider: string;
      fallbackActivated: boolean;
      slaCompliant: boolean;
    };
    expect(zoomParsed.activeProvider).toBe("zoom");
    expect(zoomParsed.fallbackActivated).toBe(true);
    expect(zoomParsed.slaCompliant).toBe(true);
  });

  it("rejects unauthenticated (401), cross-tenant IDOR (403), and DAG cycle (400)", async () => {
    const { handlers } = createLiveKitHarness();
    const unauth = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/livekit-video-room", { method: "GET" })
    );
    expect(unauth.status).toBe(401);

    const token = issueAlcalenBearerToken(
      { sub: "admin-50", tenantId: "tenant-lk-50", roles: ["admin"] },
      SECRET
    );
    const idor = await handlers.GET(
      new Request("https://alcalen.test/api/v2/alcalen/livekit-video-room?tenantId=tenant-other", {
        method: "GET",
        headers: { authorization: `Bearer ${token}` },
      })
    );
    expect(idor.status).toBe(403);

    const cycleRes = await handlers.POST(
      new Request("https://alcalen.test/api/v2/alcalen/livekit-video-room", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          bookingId: "bk-cycle",
          roomName: "cycle-room",
          mediaNodes: ["r27", "sip"],
          mediaEdges: [
            { from: "r27", to: "sip" },
            { from: "sip", to: "r27" },
          ],
        }),
      })
    );
    expect(cycleRes.status).toBe(400);
  });
});
