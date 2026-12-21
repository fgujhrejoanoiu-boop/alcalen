import { createHash } from "node:crypto";
import { decode } from "next-auth/jwt";
import {
  type AlcalenRole,
  type AuthErrorBody,
  type AuthenticatedActor,
  enforceAlcalenAuth,
  type GuardDecision,
} from "./alcalen-auth";

interface PrismaMembershipRecord {
  teamId: number;
  userId: number;
  accepted: boolean;
  role: string;
}

interface PrismaApiKeyRecord {
  hashedKey?: string;
  id: string;
  userId: number;
  teamId: number | null;
  expiresAt: Date | null;
  user?: {
    id: number;
    locked?: boolean;
    teams?: PrismaMembershipRecord[];
  } | null;
}

interface PrismaSessionRecord {
  sessionToken?: string;
  id: string;
  userId: number;
  expires: Date;
  user?: {
    id: number;
    locked?: boolean;
    teams?: PrismaMembershipRecord[];
  } | null;
}

const principalSelect = {
  id: true,
  locked: true,
  teams: { where: { accepted: true }, select: { teamId: true, userId: true, accepted: true, role: true } },
} as const;
const keySelect = {
  id: true,
  userId: true,
  teamId: true,
  expiresAt: true,
  user: { select: principalSelect },
} as const;
const sessionSelect = {
  id: true,
  userId: true,
  expires: true,
  user: { select: principalSelect },
} as const;

interface AlcalenAuthPrismaClient {
  apiKey: {
    findUnique(args: {
      where: { hashedKey: string };
      select: typeof keySelect;
    }): Promise<PrismaApiKeyRecord | null>;
    update?(args: {
      where: { id: string };
      data: { lastUsedAt: Date };
      select: { id: true };
    }): Promise<unknown>;
  };
  user?: {
    findUnique(args: {
      where: { id: number };
      select: typeof principalSelect;
    }): Promise<PrismaSessionRecord["user"]>;
  };
  session: {
    findUnique(args: {
      where: { sessionToken: string };
      select: typeof sessionSelect;
    }): Promise<PrismaSessionRecord | null>;
  };
  membership: {
    findFirst(args: {
      where: { userId: number; teamId: number; accepted: boolean };
      select: typeof principalSelect.teams.select;
    }): Promise<PrismaMembershipRecord | null>;
  };
}

interface DbAuthResolverOptions {
  prisma: AlcalenAuthPrismaClient;
  signingSecret: string;
  sessionSecret?: string;
  apiKeyPrefix?: string;
  nowMs?: () => number;
}

interface DbGuardRequest {
  headers: Record<string, string | string[] | undefined>;
  requestedTenantId?: string;
  requiredRoles?: readonly AlcalenRole[];
}

const NO_STORE_HEADERS: Record<string, string> = {
  "Cache-Control": "no-store",
  Pragma: "no-cache",
};

const SPOOFABLE_HEADERS = [
  "x-actor-roles",
  "x-actor-permissions",
  "x-actor-id",
  "x-user-roles",
  "x-forwarded-roles",
] as const;

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function getHeader(headers: Record<string, string | string[] | undefined>, name: string): string | undefined {
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) {
      return Array.isArray(v) ? v[0]?.trim() : v?.trim();
    }
  }
  return undefined;
}

function extractSessionCookie(cookieHeader: string | undefined): string | undefined {
  if (!cookieHeader) return undefined;
  const parts = cookieHeader.split(";").map((pair) => pair.trim());
  for (const key of [
    "__Secure-next-auth.session-token",
    "next-auth.session-token",
    "alcalen.session-token",
  ]) {
    const single = parts.find((pair) => pair.startsWith(`${key}=`));
    if (single) return single.slice(key.length + 1);
    const chunks = parts.filter((pair) => pair.startsWith(`${key}.`));
    if (chunks.length) {
      const ordered = Array.from({ length: chunks.length }, (_, i) =>
        chunks.find((pair) => pair.startsWith(`${key}.${i}=`))
      );
      if (ordered.some((part) => !part)) return undefined;
      return ordered.map((part) => part?.slice(part.indexOf("=") + 1)).join("");
    }
  }
  return undefined;
}

function mapMembershipRole(role: string): AlcalenRole | null {
  const normalized = role.toUpperCase();
  if (normalized === "OWNER" || normalized === "ADMIN") return "admin";
  if (normalized === "OPERATOR") return "operator";
  if (normalized === "MEMBER") return "member";
  if (normalized === "AUDITOR") return "auditor";
  return null;
}

function resolveRolesFromMemberships(
  memberships: readonly PrismaMembershipRecord[] | undefined,
  tenantTeamId: number | null
): AlcalenRole[] {
  if (!memberships || memberships.length === 0) return [];
  const accepted = memberships.filter((m) => m.accepted);
  const scoped = tenantTeamId !== null ? accepted.filter((m) => m.teamId === tenantTeamId) : accepted;
  const roles = new Set<AlcalenRole>();
  for (const m of scoped) {
    const mapped = mapMembershipRole(m.role);
    if (mapped) roles.add(mapped);
  }
  return Array.from(roles);
}

function parseTeamIdFromTenant(tenantId: string | undefined): number | null {
  if (!tenantId) return null;
  const stripped = tenantId.startsWith("team-") ? tenantId.slice(5) : tenantId;
  return /^[1-9]\d{0,9}$/.test(stripped) && Number(stripped) <= 2147483647 ? Number(stripped) : null;
}

function failAuth(status: 401 | 403, code: AuthErrorBody["error"]["code"], message: string): GuardDecision {
  return { ok: false, status, body: { error: { code, message } }, headers: NO_STORE_HEADERS };
}

function enforceTenantAndRole(actor: AuthenticatedActor, request: DbGuardRequest): GuardDecision {
  const headerTenantId = getHeader(request.headers, "x-tenant-id");
  if (headerTenantId && headerTenantId !== actor.tenantId) {
    return failAuth(
      403,
      "TENANT_HEADER_MISMATCH",
      "x-tenant-id header does not match authenticated DB principal tenant"
    );
  }
  if (request.requestedTenantId && request.requestedTenantId !== actor.tenantId) {
    return failAuth(403, "TENANT_MISMATCH", "Requested resource belongs to a different tenant");
  }
  if (actor.roles.length === 0) {
    return failAuth(403, "FORBIDDEN_ROLE", "Authenticated DB principal has no accepted tenant role");
  }
  if (request.requiredRoles && request.requiredRoles.length > 0) {
    if (!request.requiredRoles.some((r) => actor.roles.includes(r))) {
      return failAuth(
        403,
        "FORBIDDEN_ROLE",
        "Authenticated DB principal lacks required role for this operation"
      );
    }
  }
  return { ok: true, actor, headers: NO_STORE_HEADERS };
}

async function resolveApiKeyDecision(
  rawApiKey: string,
  now: number,
  options: DbAuthResolverOptions,
  request: DbGuardRequest
): Promise<GuardDecision> {
  const prefix = options.apiKeyPrefix ?? "cal_";
  const key = rawApiKey.startsWith(prefix) ? rawApiKey.slice(prefix.length) : rawApiKey;
  if (!key) return failAuth(401, "INVALID_TOKEN", "Invalid API key");
  const hashedKey = sha256Hex(key);
  const record = await options.prisma.apiKey.findUnique({
    where: { hashedKey },
    select: keySelect,
  });
  if (!record?.user || record.user.locked || record.user.id !== record.userId)
    return failAuth(401, "INVALID_TOKEN", "Invalid API key");
  if (record.expiresAt && record.expiresAt.getTime() <= now) {
    return failAuth(401, "TOKEN_EXPIRED", "API key has expired");
  }
  const tenantId = record.teamId !== null ? `team-${record.teamId}` : `user-${record.userId}`;
  const roles: AlcalenRole[] =
    record.teamId === null ? ["member"] : resolveRolesFromMemberships(record.user.teams, record.teamId);
  if (options.prisma.apiKey.update) {
    await options.prisma.apiKey.update({
      where: { id: record.id },
      data: { lastUsedAt: new Date(now) },
      select: { id: true },
    });
  }
  return enforceTenantAndRole(
    {
      actorId: `user-${record.userId}`,
      tenantId,
      roles,
      tokenType: "api-key",
      issuedAt: now,
      expiresAt: record.expiresAt ? record.expiresAt.getTime() : now + 3_600_000,
    },
    request
  );
}

async function resolveSessionDecision(
  sessionToken: string,
  now: number,
  options: DbAuthResolverOptions,
  request: DbGuardRequest
): Promise<GuardDecision> {
  let session: PrismaSessionRecord | null;
  if (options.sessionSecret && options.prisma.user && sessionToken.split(".").length === 5) {
    const claims = await decode({ token: sessionToken, secret: options.sessionSecret }).catch(() => null);
    const userId = Number(claims?.id);
    if (
      !claims ||
      claims.impersonatedBy ||
      !Number.isSafeInteger(userId) ||
      userId < 1 ||
      typeof claims.exp !== "number" ||
      !Number.isFinite(claims.exp)
    ) {
      return failAuth(401, "INVALID_TOKEN", "Invalid session");
    }
    const user = await options.prisma.user.findUnique({ where: { id: userId }, select: principalSelect });
    session = { id: String(userId), userId, user, expires: new Date(claims.exp * 1000) };
  } else {
    session = await options.prisma.session.findUnique({ where: { sessionToken }, select: sessionSelect });
  }
  if (!session?.user || session.user.locked || session.user.id !== session.userId) {
    return failAuth(401, "INVALID_TOKEN", "Invalid session");
  }
  if (session.expires.getTime() <= now) return failAuth(401, "TOKEN_EXPIRED", "Session has expired");

  const rawRequestedTenant = request.requestedTenantId ?? getHeader(request.headers, "x-tenant-id");
  const requestedTeamId = parseTeamIdFromTenant(rawRequestedTenant);
  let roles: AlcalenRole[] = [];
  let tenantId = `user-${session.userId}`;

  if (rawRequestedTenant === `user-${session.userId}`) {
    tenantId = `user-${session.userId}`;
    roles = ["member"];
  } else if (requestedTeamId !== null) {
    const membership = await options.prisma.membership.findFirst({
      where: { userId: session.userId, teamId: requestedTeamId, accepted: true },
      select: principalSelect.teams.select,
    });
    if (!membership) {
      return failAuth(
        403,
        "TENANT_MISMATCH",
        "Session user is not an accepted member of the requested tenant team"
      );
    }
    tenantId = `team-${requestedTeamId}`;
    const mapped = mapMembershipRole(membership.role);
    roles = mapped ? [mapped] : [];
  } else {
    if (rawRequestedTenant !== undefined) return failAuth(403, "TENANT_MISMATCH", "Invalid tenant");
    const accepted = session.user.teams?.filter((m) => m.accepted) ?? [];
    if (accepted.length > 1) return failAuth(403, "TENANT_MISMATCH", "Select an explicit tenant");
    if (accepted.length === 1) {
      tenantId = `team-${accepted[0].teamId}`;
      const role = mapMembershipRole(accepted[0].role);
      roles = role ? [role] : [];
    } else {
      roles = ["member"];
    }
  }

  return enforceTenantAndRole(
    {
      actorId: `user-${session.userId}`,
      tenantId,
      roles,
      tokenType: "bearer",
      issuedAt: now,
      expiresAt: session.expires.getTime(),
    },
    request
  );
}

function createDbAlcalenAuthResolver(options: DbAuthResolverOptions) {
  const nowFn = options.nowMs ?? (() => Date.now());

  return async function resolveRequest(request: DbGuardRequest): Promise<GuardDecision> {
    const now = nowFn();
    const rawApiKey = getHeader(request.headers, "x-api-key");
    const rawAuth = getHeader(request.headers, "authorization");
    const sessionToken = extractSessionCookie(getHeader(request.headers, "cookie"));

    if (!rawApiKey && !rawAuth && !sessionToken) {
      const hasSpoofed = SPOOFABLE_HEADERS.some((h) => Boolean(getHeader(request.headers, h)));
      return failAuth(
        401,
        hasSpoofed ? "SPOOFED_IDENTITY_REJECTED" : "UNAUTHORIZED",
        hasSpoofed
          ? "Raw identity or role headers are never trusted without verified DB credentials"
          : "Missing verified API key, session cookie, or Bearer token"
      );
    }

    if (rawApiKey && rawAuth) return failAuth(401, "INVALID_TOKEN", "Use one credential");
    if (rawApiKey) return resolveApiKeyDecision(rawApiKey, now, options, request);
    if (!rawAuth && sessionToken) return resolveSessionDecision(sessionToken, now, options, request);

    return enforceAlcalenAuth(
      {
        headers: request.headers,
        requestedTenantId: request.requestedTenantId,
        requiredRoles: request.requiredRoles,
      },
      { signingSecret: options.signingSecret, nowMs: nowFn }
    );
  };
}

export { createDbAlcalenAuthResolver, sha256Hex };
export type {
  AlcalenAuthPrismaClient,
  DbAuthResolverOptions,
  DbGuardRequest,
  PrismaApiKeyRecord,
  PrismaMembershipRecord,
  PrismaSessionRecord,
};
