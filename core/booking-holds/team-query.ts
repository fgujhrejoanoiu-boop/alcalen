import type { PrismaTransaction } from "@calcom/prisma";
import type { z } from "zod";
import { createDbAlcalenAuthResolver } from "../../apps/api/v2/src/modules/alcalen/alcalen-db-auth";
import { loadAlcalenEnv, runtimeEnv } from "../../apps/api/v2/src/modules/alcalen/alcalen-env";
import { resolveDefaultAlcalenPrismaClient } from "../../apps/api/v2/src/modules/alcalen/alcalen-prisma-bootstrap";
import { TenantTokenBucketLimiter } from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import { authorizeBookingTeam } from "./access";

const headers = { "cache-control": "private, no-store", vary: "Authorization, Cookie, X-Tenant-Id" };
function denied(status: number) {
  return Response.json({ error: "Team query unavailable" }, { status, headers });
}
async function body(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const bytes = new Uint8Array(4096);
  let size = 0;
  for (;;) {
    const part = await reader.read();
    if (part.done) break;
    if (part.value.length + size > bytes.length) {
      await reader.cancel();
      return null;
    }
    bytes.set(part.value, size);
    size += part.value.length;
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, size)));
  } catch {
    return null;
  }
}
function teamQuery<T>(
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  query: (db: PrismaTransaction, teamId: number, input: T) => Promise<unknown>
) {
  let limiter: TenantTokenBucketLimiter | undefined;
  return async function post(request: Request): Promise<Response> {
    try {
      const credentials = Object.fromEntries(request.headers.entries());
      if (
        request.headers.has("cookie") &&
        !request.headers.has("authorization") &&
        !request.headers.has("x-api-key") &&
        credentials.origin !== new URL(runtimeEnv.NEXTAUTH_URL || request.url).origin
      )
        return denied(403);
      const requestedTenantId = request.headers.get("x-tenant-id") ?? "";
      if (!/^team-[1-9]\d{0,9}$/.test(requestedTenantId)) return denied(400);
      const prisma = resolveDefaultAlcalenPrismaClient();
      const config = loadAlcalenEnv(runtimeEnv);
      const resolve = createDbAlcalenAuthResolver({
        prisma,
        signingSecret: config.ALCALEN_SIGNING_SECRET,
        sessionSecret: runtimeEnv.NEXTAUTH_SECRET,
        apiKeyPrefix: runtimeEnv.API_KEY_PREFIX,
      });
      const auth = await resolve({ headers: credentials, requestedTenantId, requiredRoles: ["admin"] });
      if (!auth.ok) return denied(auth.status);
      const rpm = config.ALCALEN_DEFAULT_RATE_LIMIT_RPM;
      limiter ??= new TenantTokenBucketLimiter(rpm, rpm / 60);
      const rate = limiter.consume(auth.actor.tenantId);
      if (!rate.allowed)
        return Response.json(
          { error: "Too many team queries" },
          { status: 429, headers: { ...headers, "retry-after": String(rate.retryAfterSeconds) } }
        );
      if (credentials["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json")
        return denied(415);
      const parsed = schema.safeParse(await body(request));
      if (!parsed.success) return denied(400);
      return await prisma.$transaction(async (tx) => {
        const live = await authorizeBookingTeam(tx, auth);
        if (!live.ok) return denied(live.status);
        const data = await query(tx, Number(requestedTenantId.slice(5)), parsed.data);
        return Response.json({ data }, { headers });
      });
    } catch {
      return denied(503);
    }
  };
}
export { teamQuery };
