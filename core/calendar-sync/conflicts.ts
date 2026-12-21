import { z } from "zod";

const instant = z.string().datetime({ offset: true });
const range = z
  .object({ start: instant, end: instant })
  .refine((x) => Date.parse(x.start) < Date.parse(x.end), "Window end must follow start");
const version = z.object({ etag: z.string().min(1).max(256), updatedAt: instant, deleted: z.boolean() });
const comparison = z.object({
  local: version,
  remote: version,
  policy: z.enum(["SERVER_WINS", "LATEST_REVISION", "MANUAL_REVIEW"]),
  candidate: range.optional(),
  busy: z.array(range).max(200).default([]),
});
function resolveDelta(value: z.infer<typeof comparison>) {
  const { local, remote, policy, candidate, busy } = value;
  const diff = Date.parse(remote.updatedAt) - Date.parse(local.updatedAt);
  const overlap =
    candidate &&
    busy.some(
      (r) =>
        Date.parse(r.start) < Date.parse(candidate.end) && Date.parse(candidate.start) < Date.parse(r.end)
    );
  if (local.etag === remote.etag && local.deleted === remote.deleted) return "NO_CONFLICT";
  if (policy === "MANUAL_REVIEW") return "MANUAL_REVIEW";
  if (policy === "SERVER_WINS" || diff < 0) return "KEEP_LOCAL";
  if (diff === 0 || (local.deleted && !remote.deleted)) return "MANUAL_REVIEW";
  if (remote.deleted) return "APPLY_TOMBSTONE";
  return overlap ? "MANUAL_REVIEW" : "ACCEPT_REMOTE";
}
function retryPolicy(status: number, retryAfterSec: number | undefined, hits: number) {
  if (status === 401 || status === 403) return { action: "REAUTHORIZE", delayMs: 0 };
  if (status === 410) return { action: "FULL_SYNC", delayMs: 0 };
  if (status === 429 || status >= 500) {
    if (hits >= 8) return { action: "OPERATOR_REVIEW", delayMs: 0 };
    return {
      action: "RETRY",
      delayMs: Math.max((retryAfterSec ?? 0) * 1000, Math.min(60000, 500 * 2 ** Math.max(0, hits - 1))),
    };
  }
  if (status < 200 || status >= 300) return { action: "OPERATOR_REVIEW", delayMs: 0 };
  return { action: "CONTINUE", delayMs: 0 };
}
export { comparison, resolveDelta, retryPolicy };
