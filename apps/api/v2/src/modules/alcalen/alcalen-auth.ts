import { createHmac, timingSafeEqual } from "node:crypto";

type AlcalenRole = "admin" | "operator" | "member" | "auditor" | "service";

interface AuthenticatedActor {
  actorId: string;
  tenantId: string;
  roles: readonly AlcalenRole[];
  tokenType: "bearer" | "api-key";
  issuedAt: number;
  expiresAt: number;
}

interface AuthErrorBody {
  error: {
    code:
      | "UNAUTHORIZED"
      | "INVALID_TOKEN"
      | "TOKEN_EXPIRED"
      | "SPOOFED_IDENTITY_REJECTED"
      | "TENANT_MISMATCH"
      | "TENANT_HEADER_MISMATCH"
      | "FORBIDDEN_ROLE";
    message: string;
  };
}

interface AuthResult {
  ok: true;
  actor: AuthenticatedActor;
  headers: Record<string, string>;
}

interface AuthFailure {
  ok: false;
  status: 401 | 403;
  body: AuthErrorBody;
  headers: Record<string, string>;
}

type GuardDecision = AuthResult | AuthFailure;

interface AlcalenAuthConfig {
  signingSecret: string;
  apiKeys?: ReadonlyMap<string, Omit<AuthenticatedActor, "tokenType" | "issuedAt" | "expiresAt">>;
  nowMs?: () => number;
}

interface GuardRequest {
  headers: Record<string, string | string[] | undefined>;
  requestedTenantId?: string;
  requiredRoles?: readonly AlcalenRole[];
}

const VALID_ROLES: ReadonlySet<AlcalenRole> = new Set<AlcalenRole>([
  "admin",
  "operator",
  "member",
  "auditor",
  "service",
]);
const SPOOFABLE_HEADERS = [
  "x-actor-roles",
  "x-actor-permissions",
  "x-actor-id",
  "x-user-roles",
  "x-forwarded-roles",
] as const;

const NO_STORE_HEADERS: Record<string, string> = {
  "Cache-Control": "no-store",
  Pragma: "no-cache",
};

function getHeader(headers: Record<string, string | string[] | undefined>, name: string): string | undefined {
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) {
      if (Array.isArray(value)) {
        return value[0]?.trim();
      }
      if (typeof value === "string") {
        return value.trim();
      }
      return undefined;
    }
  }
  return undefined;
}

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

function base64UrlEncode(input: string | Buffer): string {
  return (typeof input === "string" ? Buffer.from(input) : input).toString("base64url");
}

function base64UrlDecode(input: string): string {
  const normalized = input.replaceAll("-", "+").replaceAll("_", "/");
  let pad = "";
  if (normalized.length % 4 !== 0) {
    pad = "=".repeat(4 - (normalized.length % 4));
  }
  return Buffer.from(normalized + pad, "base64").toString("utf8");
}

function signSegment(signingInput: string, secret: string): string {
  const digest = createHmac("sha256", secret).update(signingInput).digest();
  return base64UrlEncode(digest);
}

function issueAlcalenBearerToken(
  payload: {
    sub: string;
    tenantId: string;
    roles: readonly AlcalenRole[];
    iat?: number;
    exp?: number;
  },
  signingSecret: string,
  nowMs: () => number = (): number => Date.now()
): string {
  if (!signingSecret || signingSecret.trim().length < 32) {
    throw new Error("Alcalen signing secret must be at least 32 characters");
  }
  const nowSec = Math.floor(nowMs() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const claims = base64UrlEncode(
    JSON.stringify({
      sub: payload.sub,
      tenantId: payload.tenantId,
      roles: [...payload.roles],
      iat: payload.iat ?? nowSec,
      exp: payload.exp ?? nowSec + 3600,
    })
  );
  const signingInput = `${header}.${claims}`;
  const sig = signSegment(signingInput, signingSecret);
  return `${signingInput}.${sig}`;
}

function fail(status: 401 | 403, code: AuthErrorBody["error"]["code"], message: string): AuthFailure {
  return {
    ok: false,
    status,
    body: { error: { code, message } },
    headers: { ...NO_STORE_HEADERS },
  };
}

function verifyBearerToken(
  token: string,
  signingSecret: string,
  nowMs: () => number
): { ok: true; actor: AuthenticatedActor } | AuthFailure {
  if (signingSecret.trim().length < 32 || token.length > 8192) {
    return fail(401, "INVALID_TOKEN", "Invalid signing configuration or token length");
  }
  const parts = token.split(".");
  if (parts.length !== 3) {
    return fail(401, "INVALID_TOKEN", "Malformed bearer token");
  }
  const [headerB64, payloadB64, sigB64] = parts;
  if (!headerB64 || !payloadB64 || !sigB64) {
    return fail(401, "INVALID_TOKEN", "Malformed bearer token segments");
  }

  let parsedHeader: unknown;
  let parsedPayload: unknown;
  try {
    parsedHeader = JSON.parse(base64UrlDecode(headerB64));
    parsedPayload = JSON.parse(base64UrlDecode(payloadB64));
  } catch {
    return fail(401, "INVALID_TOKEN", "Unable to decode bearer token");
  }

  if (
    typeof parsedHeader !== "object" ||
    parsedHeader === null ||
    (parsedHeader as Record<string, unknown>).alg !== "HS256"
  ) {
    return fail(401, "INVALID_TOKEN", "Unsupported token signing algorithm");
  }

  const expectedSig = signSegment(`${headerB64}.${payloadB64}`, signingSecret);
  if (!constantTimeEquals(expectedSig, sigB64)) {
    return fail(401, "INVALID_TOKEN", "Invalid bearer token signature");
  }

  if (typeof parsedPayload !== "object" || parsedPayload === null) {
    return fail(401, "INVALID_TOKEN", "Invalid token claims");
  }
  const claims = parsedPayload as Record<string, unknown>;
  const sub = typeof claims.sub === "string" ? claims.sub.trim() : "";
  const tenantId = typeof claims.tenantId === "string" ? claims.tenantId.trim() : "";
  const iat = typeof claims.iat === "number" ? claims.iat : Number.NaN;
  const exp = typeof claims.exp === "number" ? claims.exp : Number.NaN;
  const rawRoles = Array.isArray(claims.roles) ? claims.roles : null;

  if (!sub || !tenantId || !Number.isFinite(iat) || !Number.isFinite(exp) || !rawRoles) {
    return fail(401, "INVALID_TOKEN", "Token missing required identity claims");
  }

  const nowSec = Math.floor(nowMs() / 1000);
  if (!Number.isSafeInteger(iat) || !Number.isSafeInteger(exp) || iat > nowSec + 30) {
    return fail(401, "INVALID_TOKEN", "Invalid token timestamps");
  }
  if (exp <= nowSec) {
    return fail(401, "TOKEN_EXPIRED", "Bearer token has expired");
  }

  if (exp <= iat) return fail(401, "INVALID_TOKEN", "Invalid token lifetime");
  const verifiedRoles: AlcalenRole[] = [];
  for (const role of rawRoles) {
    if (typeof role === "string" && VALID_ROLES.has(role as AlcalenRole)) {
      verifiedRoles.push(role as AlcalenRole);
    }
  }

  return {
    ok: true,
    actor: {
      actorId: sub,
      tenantId,
      roles: Object.freeze(verifiedRoles),
      tokenType: "bearer",
      issuedAt: iat,
      expiresAt: exp,
    },
  };
}

function verifyApiKey(
  presentedKey: string,
  apiKeys: ReadonlyMap<string, Omit<AuthenticatedActor, "tokenType" | "issuedAt" | "expiresAt">>,
  nowMs: () => number
): { ok: true; actor: AuthenticatedActor } | AuthFailure {
  let matched: Omit<AuthenticatedActor, "tokenType" | "issuedAt" | "expiresAt"> | undefined;
  for (const [registeredKey, identity] of Array.from(apiKeys.entries())) {
    if (constantTimeEquals(registeredKey, presentedKey)) {
      matched = identity;
    }
  }
  if (!matched) {
    return fail(401, "INVALID_TOKEN", "Invalid API key");
  }
  const nowSec = Math.floor(nowMs() / 1000);
  return {
    ok: true,
    actor: {
      actorId: matched.actorId,
      tenantId: matched.tenantId,
      roles: Object.freeze([...matched.roles]),
      tokenType: "api-key",
      issuedAt: nowSec,
      expiresAt: nowSec + 3600,
    },
  };
}

/**
 * Fail-closed server-side authentication, tenant-isolation, and RBAC guard.
 * Never trusts spoofable raw identity headers; requires a verified Bearer token or API key.
 */
function enforceAlcalenAuth(request: GuardRequest, config: AlcalenAuthConfig): GuardDecision {
  const nowMs: () => number = config.nowMs ?? ((): number => Date.now());
  const authHeader = getHeader(request.headers, "authorization");
  const apiKeyHeader = getHeader(request.headers, "x-alcalen-api-key");

  if (!authHeader && !apiKeyHeader) {
    const hasSpoofed = SPOOFABLE_HEADERS.some((h) => Boolean(getHeader(request.headers, h)));
    if (hasSpoofed) {
      return fail(
        401,
        "SPOOFED_IDENTITY_REJECTED",
        "Unverified identity headers are rejected; provide a valid Bearer token or API key"
      );
    }
    return fail(401, "UNAUTHORIZED", "Missing authentication credentials");
  }

  let verified: { ok: true; actor: AuthenticatedActor } | AuthFailure;
  if (authHeader) {
    const match = /^Bearer\s+(\S+)$/i.exec(authHeader);
    if (!match || !match[1]) {
      return fail(401, "INVALID_TOKEN", "Authorization header must use Bearer scheme");
    }
    verified = verifyBearerToken(match[1], config.signingSecret, nowMs);
  } else if (apiKeyHeader && config.apiKeys) {
    verified = verifyApiKey(apiKeyHeader, config.apiKeys, nowMs);
  } else {
    return fail(401, "INVALID_TOKEN", "API key authentication is not configured");
  }

  if (!verified.ok) {
    return verified;
  }

  const { actor } = verified;

  const headerTenantId = getHeader(request.headers, "x-tenant-id");
  if (headerTenantId && headerTenantId !== actor.tenantId) {
    return fail(
      403,
      "TENANT_HEADER_MISMATCH",
      "Header tenant identifier does not match authenticated tenant"
    );
  }

  if (request.requestedTenantId && request.requestedTenantId !== actor.tenantId) {
    return fail(403, "TENANT_MISMATCH", "Cross-tenant resource access is forbidden");
  }

  if (request.requiredRoles && request.requiredRoles.length > 0) {
    if (actor.roles.length === 0) {
      return fail(403, "FORBIDDEN_ROLE", "Actor has no assigned roles");
    }
    const allowed = request.requiredRoles.some((role) => actor.roles.includes(role));
    if (!allowed) {
      return fail(403, "FORBIDDEN_ROLE", "Actor lacks required role for this operation");
    }
  }

  return {
    ok: true,
    actor,
    headers: { ...NO_STORE_HEADERS },
  };
}

export { enforceAlcalenAuth, issueAlcalenBearerToken };
export type {
  AlcalenAuthConfig,
  AlcalenRole,
  AuthErrorBody,
  AuthFailure,
  AuthResult,
  AuthenticatedActor,
  GuardDecision,
  GuardRequest,
};
