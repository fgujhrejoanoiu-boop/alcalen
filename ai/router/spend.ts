import type { PrismaTransaction } from "@calcom/prisma";
import { z } from "zod";
import { runtimeEnv } from "../../apps/api/v2/src/modules/alcalen/alcalen-env";
import { AlcalenDomainInvariantError } from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

const policies = z.record(z.number().int().min(0).max(Number.MAX_SAFE_INTEGER));
function dailyBudget(tenantId: string) {
  let configured: Record<string, number>;
  try {
    configured = policies.parse(JSON.parse(runtimeEnv.ALCALEN_AI_DAILY_BUDGETS ?? "{}"));
  } catch {
    throw new AlcalenDomainInvariantError(503, "INVALID_SPEND_POLICY", "AI spend policy unavailable");
  }
  if (!Object.hasOwn(configured, tenantId))
    throw new AlcalenDomainInvariantError(403, "SPEND_NOT_ENABLED", "No AI budget assigned to this tenant");
  return configured[tenantId];
}
async function reserveDailyBudget(tx: PrismaTransaction | undefined, tenantId: string, amount: number) {
  if (!tx)
    throw new AlcalenDomainInvariantError(
      503,
      "RESERVATION_UNAVAILABLE",
      "Reservation transaction unavailable"
    );
  const limit = dailyBudget(tenantId);
  // Acquire first, then read a fresh PostgreSQL snapshot after any concurrent reservation commits.
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${"r38:daily:" + tenantId},0))`;
  const [row] = await tx.$queryRaw<{ spent: bigint; day: string }[]>`
 SELECT COALESCE(SUM((payload_json::jsonb->>'reservedUsdMicros')::bigint),0)::bigint AS spent,
 to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC','YYYY-MM-DD') AS day
 FROM alcalen_ai_f10_state_f10
 WHERE tenant_id=${tenantId}
 AND created_at >= date_trunc('day',CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
 AND created_at < date_trunc('day',CURRENT_TIMESTAMP AT TIME ZONE 'UTC') + interval '1 day'`;
  if (!row || row.spent < BigInt(0) || row.spent + BigInt(amount) > BigInt(limit))
    throw new AlcalenDomainInvariantError(
      409,
      "AI_BUDGET_EXHAUSTED",
      "This reservation exceeds the remaining UTC daily budget"
    );
  // Keep consumed reservations counted through the day, even if the proposal is later removed.
  return { reservedUsdMicros: amount, budgetDay: row.day };
}
export { reserveDailyBudget };
