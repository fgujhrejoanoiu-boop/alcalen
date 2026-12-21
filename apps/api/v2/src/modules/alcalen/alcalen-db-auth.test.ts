import { describe, expect, it, vi } from "vitest";
import { issueAlcalenBearerToken } from "./alcalen-auth";
import { type AlcalenAuthPrismaClient, createDbAlcalenAuthResolver, sha256Hex } from "./alcalen-db-auth";
import { AlcalenEnvError, loadAlcalenEnv } from "./alcalen-env";

const SIGNING_SECRET = "alcalen-super-secure-production-secret-key-2026";

function createMockAuthPrisma(): AlcalenAuthPrismaClient {
  return {
    user: { findUnique: vi.fn(async () => null) },
    apiKey: {
      findUnique: vi.fn(async () => null),
      update: vi.fn(async () => ({})),
    },
    session: {
      findUnique: vi.fn(async () => null),
    },
    membership: {
      findFirst: vi.fn(async () => null),
    },
  };
}

describe("Alcalen Env Loader & DB-Backed Auth Resolver", () => {
  it("fails closed when signing secret is missing or shorter than 32 chars", () => {
    expect(() => loadAlcalenEnv({})).toThrow(AlcalenEnvError);
    expect(() => loadAlcalenEnv({ ALCALEN_SIGNING_SECRET: "too-short" })).toThrow(AlcalenEnvError);

    const valid = loadAlcalenEnv({ ALCALEN_SIGNING_SECRET: SIGNING_SECRET, NODE_ENV: "test" });
    expect(valid.ALCALEN_SIGNING_SECRET).toBe(SIGNING_SECRET);
    expect(valid.ALCALEN_DEFAULT_RATE_LIMIT_RPM).toBe(120);
  });

  it("authenticates a valid API key via SHA-256 hashedKey lookup in prisma.apiKey", async () => {
    const prisma = createMockAuthPrisma();
    const rawKey = "cal_live_key_998877665544332211";
    const expectedHash = sha256Hex(rawKey.slice(4));
    const now = 1_700_000_000_000;

    vi.mocked(prisma.apiKey.findUnique).mockResolvedValueOnce({
      id: "key-1",
      userId: 42,
      teamId: 101,
      expiresAt: new Date(now + 60_000),
      user: {
        locked: false,
        id: 42,
        teams: [{ teamId: 101, userId: 42, accepted: true, role: "ADMIN" }],
      },
    });

    const resolveAuth = createDbAlcalenAuthResolver({
      prisma,
      signingSecret: SIGNING_SECRET,
      nowMs: () => now,
    });

    const decision = await resolveAuth({
      headers: { "x-api-key": rawKey },
      requiredRoles: ["admin"],
    });

    expect(prisma.apiKey.findUnique).toHaveBeenCalledWith({
      where: { hashedKey: expectedHash },
      select: expect.objectContaining({ user: expect.any(Object), expiresAt: true }),
    });
    expect(decision.ok).toBe(true);
    if (decision.ok) {
      expect(decision.actor.tenantId).toBe("team-101");
      expect(decision.actor.roles).toContain("admin");
    }
  });

  it("rejects spoofed identity headers without verified DB credentials (401)", async () => {
    const prisma = createMockAuthPrisma();
    const resolveAuth = createDbAlcalenAuthResolver({
      prisma,
      signingSecret: SIGNING_SECRET,
    });

    const decision = await resolveAuth({
      headers: {
        "x-tenant-id": "team-101",
        "x-actor-id": "user-1",
        "x-actor-roles": "admin",
        "x-actor-permissions": "all",
      },
    });

    expect(decision.ok).toBe(false);
    if (!decision.ok) {
      expect(decision.status).toBe(401);
      expect(decision.body.error.code).toBe("SPOOFED_IDENTITY_REJECTED");
      expect(decision.headers["Cache-Control"]).toBe("no-store");
    }
  });

  it("authenticates session cookie + prisma.membership and blocks cross-tenant access (403)", async () => {
    const prisma = createMockAuthPrisma();
    const now = 1_700_000_000_000;

    vi.mocked(prisma.session.findUnique).mockResolvedValue({
      id: "sess-1",
      userId: 7,
      expires: new Date(now + 120_000),
      user: {
        locked: false,
        id: 7,
        teams: [{ teamId: 55, userId: 7, accepted: true, role: "OWNER" }],
      },
    });
    vi.mocked(prisma.membership.findFirst).mockResolvedValueOnce(null);

    const resolveAuth = createDbAlcalenAuthResolver({
      prisma,
      signingSecret: SIGNING_SECRET,
      nowMs: () => now,
    });

    const crossTenant = await resolveAuth({
      headers: { cookie: "next-auth.session-token=tok-abc-123" },
      requestedTenantId: "team-999",
    });
    expect(crossTenant.ok).toBe(false);
    if (!crossTenant.ok) {
      expect(crossTenant.status).toBe(403);
      expect(crossTenant.body.error.code).toBe("TENANT_MISMATCH");
    }

    vi.mocked(prisma.membership.findFirst).mockResolvedValueOnce({
      teamId: 55,
      userId: 7,
      accepted: true,
      role: "OWNER",
    });
    const allowed = await resolveAuth({
      headers: { cookie: "next-auth.session-token=tok-abc-123" },
      requestedTenantId: "team-55",
      requiredRoles: ["admin"],
    });
    expect(allowed.ok).toBe(true);
  });

  it("verifies signed HMAC-SHA256 Bearer tokens and rejects insufficient roles (403)", async () => {
    const prisma = createMockAuthPrisma();
    const now = 1_700_000_000_000;
    const token = issueAlcalenBearerToken(
      {
        sub: "user-9",
        tenantId: "team-9",
        roles: ["auditor"],
        iat: Math.floor(now / 1000),
        exp: Math.floor(now / 1000) + 60,
      },
      SIGNING_SECRET
    );

    const resolveAuth = createDbAlcalenAuthResolver({
      prisma,
      signingSecret: SIGNING_SECRET,
      nowMs: () => now,
    });

    const denied = await resolveAuth({
      headers: { authorization: `Bearer ${token}` },
      requiredRoles: ["admin", "operator"],
    });
    expect(denied.ok).toBe(false);
    if (!denied.ok) {
      expect(denied.status).toBe(403);
      expect(denied.body.error.code).toBe("FORBIDDEN_ROLE");
    }
  });
});

describe("Alcalen credential boundaries", () => {
  it("requires an independent, nonblank signing secret", () => {
    expect(() => loadAlcalenEnv({ CALENDSO_ENCRYPTION_KEY: SIGNING_SECRET })).toThrow();
    expect(() => loadAlcalenEnv({ ALCALEN_SIGNING_SECRET: " ".repeat(40) })).toThrow();
    expect(() =>
      loadAlcalenEnv({ ALCALEN_SIGNING_SECRET: SIGNING_SECRET, CALENDSO_ENCRYPTION_KEY: SIGNING_SECRET })
    ).toThrow();
  });
  it("never promotes a personal key through unrelated team memberships", async () => {
    const prisma = createMockAuthPrisma();
    vi.mocked(prisma.apiKey.findUnique).mockResolvedValue({
      id: "k",
      userId: 10,
      teamId: null,
      expiresAt: null,
      user: { id: 10, locked: false, teams: [{ teamId: 8, userId: 10, role: "OWNER", accepted: true }] },
    });
    const resolve = createDbAlcalenAuthResolver({ prisma, signingSecret: SIGNING_SECRET });
    const headers = { "x-api-key": "key" };
    expect(await resolve({ headers, requiredRoles: ["admin"] })).toMatchObject({ ok: false, status: 403 });
    expect(await resolve({ headers, requiredRoles: ["member"] })).toMatchObject({
      ok: true,
      actor: { tenantId: "user-10", roles: ["member"] },
    });
    expect(await resolve({ headers: { ...headers, authorization: "Bearer other" } })).toMatchObject({
      ok: false,
      status: 401,
    });
  });
  it("requires a specific team for multi-team sessions and checks account locks", async () => {
    const prisma = createMockAuthPrisma();
    const user = {
      id: 42,
      locked: false,
      teams: [1, 2].map((teamId) => ({ teamId, userId: 42, role: "ADMIN", accepted: true })),
    };
    const session = { id: "id", userId: 42, user, expires: new Date(Date.now() + 60000) };
    vi.mocked(prisma.session.findUnique).mockResolvedValue(session);
    const resolve = createDbAlcalenAuthResolver({ prisma, signingSecret: SIGNING_SECRET });
    const headers = { cookie: "alcalen.session-token=session" };
    expect(await resolve({ headers })).toMatchObject({ ok: false, status: 403 });
    expect(await resolve({ headers, requestedTenantId: "user-42" })).toMatchObject({
      ok: true,
      actor: { roles: ["member"] },
    });
    user.locked = true;
    expect(await resolve({ headers })).toMatchObject({ ok: false, status: 401 });
  });
});
