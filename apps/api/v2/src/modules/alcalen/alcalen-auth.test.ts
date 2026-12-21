import { describe, expect, it } from "vitest";
import { type AlcalenAuthConfig, enforceAlcalenAuth, issueAlcalenBearerToken } from "./alcalen-auth";

const TEST_SECRET = "alcalen-test-signing-secret-32chars-minimum";
const FIXED_NOW_MS = 1_790_000_000_000;

const BASE_CONFIG: AlcalenAuthConfig = {
  signingSecret: TEST_SECRET,
  nowMs: () => FIXED_NOW_MS,
  apiKeys: new Map([
    [
      "ak_live_tenant_a_key_001",
      {
        actorId: "svc-tenant-a",
        tenantId: "tenant-a",
        roles: ["service", "operator"],
      },
    ],
  ]),
};

describe("enforceAlcalenAuth", () => {
  it("authenticates a valid HS256 Bearer token with matching tenant and required role", () => {
    const token = issueAlcalenBearerToken(
      { sub: "user-1", tenantId: "tenant-a", roles: ["operator"] },
      TEST_SECRET,
      () => FIXED_NOW_MS
    );

    const decision = enforceAlcalenAuth(
      {
        headers: {
          authorization: `Bearer ${token}`,
          "x-tenant-id": "tenant-a",
        },
        requestedTenantId: "tenant-a",
        requiredRoles: ["admin", "operator"],
      },
      BASE_CONFIG
    );

    expect(decision.ok).toBe(true);
    if (decision.ok) {
      expect(decision.actor.actorId).toBe("user-1");
      expect(decision.actor.tenantId).toBe("tenant-a");
      expect(decision.actor.roles).toEqual(["operator"]);
      expect(decision.headers["Cache-Control"]).toBe("no-store");
    }
  });

  it("authenticates a valid registered API key with constant-time comparison", () => {
    const decision = enforceAlcalenAuth(
      {
        headers: { "x-alcalen-api-key": "ak_live_tenant_a_key_001" },
        requestedTenantId: "tenant-a",
        requiredRoles: ["service"],
      },
      BASE_CONFIG
    );

    expect(decision.ok).toBe(true);
    if (decision.ok) {
      expect(decision.actor.tokenType).toBe("api-key");
      expect(decision.actor.tenantId).toBe("tenant-a");
    }
  });

  it("returns 401 UNAUTHORIZED when credentials are completely absent", () => {
    const decision = enforceAlcalenAuth({ headers: {} }, BASE_CONFIG);
    expect(decision.ok).toBe(false);
    if (!decision.ok) {
      expect(decision.status).toBe(401);
      expect(decision.body.error.code).toBe("UNAUTHORIZED");
      expect(decision.headers["Cache-Control"]).toBe("no-store");
    }
  });

  it("returns 401 SPOOFED_IDENTITY_REJECTED when only spoofable raw identity headers are sent", () => {
    const decision = enforceAlcalenAuth(
      {
        headers: {
          "x-actor-id": "admin-spoof",
          "x-actor-roles": "admin",
          "x-actor-permissions": "*",
          "x-tenant-id": "tenant-a",
        },
        requestedTenantId: "tenant-a",
        requiredRoles: ["admin"],
      },
      BASE_CONFIG
    );

    expect(decision.ok).toBe(false);
    if (!decision.ok) {
      expect(decision.status).toBe(401);
      expect(decision.body.error.code).toBe("SPOOFED_IDENTITY_REJECTED");
    }
  });

  it("returns 401 INVALID_TOKEN when bearer token signature is tampered", () => {
    const token = issueAlcalenBearerToken(
      { sub: "user-1", tenantId: "tenant-a", roles: ["admin"] },
      TEST_SECRET,
      () => FIXED_NOW_MS
    );
    const tampered = `${token.slice(0, -4)}AAAA`;

    const decision = enforceAlcalenAuth({ headers: { authorization: `Bearer ${tampered}` } }, BASE_CONFIG);

    expect(decision.ok).toBe(false);
    if (!decision.ok) {
      expect(decision.status).toBe(401);
      expect(decision.body.error.code).toBe("INVALID_TOKEN");
    }
  });

  it("returns 401 TOKEN_EXPIRED when bearer token is expired", () => {
    const pastSec = Math.floor(FIXED_NOW_MS / 1000) - 600;
    const token = issueAlcalenBearerToken(
      { sub: "user-1", tenantId: "tenant-a", roles: ["admin"], iat: pastSec - 600, exp: pastSec },
      TEST_SECRET,
      () => FIXED_NOW_MS
    );

    const decision = enforceAlcalenAuth({ headers: { authorization: `Bearer ${token}` } }, BASE_CONFIG);

    expect(decision.ok).toBe(false);
    if (!decision.ok) {
      expect(decision.status).toBe(401);
      expect(decision.body.error.code).toBe("TOKEN_EXPIRED");
    }
  });

  it("returns 403 TENANT_HEADER_MISMATCH when x-tenant-id conflicts with verified token tenant", () => {
    const token = issueAlcalenBearerToken(
      { sub: "user-1", tenantId: "tenant-a", roles: ["admin"] },
      TEST_SECRET,
      () => FIXED_NOW_MS
    );

    const decision = enforceAlcalenAuth(
      {
        headers: {
          authorization: `Bearer ${token}`,
          "x-tenant-id": "tenant-b",
        },
      },
      BASE_CONFIG
    );

    expect(decision.ok).toBe(false);
    if (!decision.ok) {
      expect(decision.status).toBe(403);
      expect(decision.body.error.code).toBe("TENANT_HEADER_MISMATCH");
    }
  });

  it("returns 403 TENANT_MISMATCH on cross-tenant resource access (IDOR protection)", () => {
    const token = issueAlcalenBearerToken(
      { sub: "user-1", tenantId: "tenant-a", roles: ["admin"] },
      TEST_SECRET,
      () => FIXED_NOW_MS
    );

    const decision = enforceAlcalenAuth(
      {
        headers: { authorization: `Bearer ${token}` },
        requestedTenantId: "tenant-b",
      },
      BASE_CONFIG
    );

    expect(decision.ok).toBe(false);
    if (!decision.ok) {
      expect(decision.status).toBe(403);
      expect(decision.body.error.code).toBe("TENANT_MISMATCH");
    }
  });

  it("returns 403 FORBIDDEN_ROLE when actor has empty roles or lacks required role, ignoring spoofed headers", () => {
    const emptyRoleToken = issueAlcalenBearerToken(
      { sub: "user-2", tenantId: "tenant-a", roles: [] },
      TEST_SECRET,
      () => FIXED_NOW_MS
    );

    const decision = enforceAlcalenAuth(
      {
        headers: {
          authorization: `Bearer ${emptyRoleToken}`,
          "x-actor-roles": "admin",
        },
        requestedTenantId: "tenant-a",
        requiredRoles: ["admin"],
      },
      BASE_CONFIG
    );

    expect(decision.ok).toBe(false);
    if (!decision.ok) {
      expect(decision.status).toBe(403);
      expect(decision.body.error.code).toBe("FORBIDDEN_ROLE");
    }
  });
});
