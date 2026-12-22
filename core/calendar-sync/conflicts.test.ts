import { expect, it } from "vitest";
import { comparison, resolveDelta, retryPolicy } from "./conflicts";

const sample = {
  policy: "LATEST_REVISION",
  local: { etag: "z", updatedAt: "2026-11-01T01:30:00-04:00", deleted: false },
  remote: { etag: "a", updatedAt: "2026-11-01T01:30:00-05:00", deleted: false },
};
it("orders UTC instants across a DST fold instead of sorting opaque ETags", () => {
  expect(resolveDelta(comparison.parse(sample))).toBe("ACCEPT_REMOTE");
});
it("holds ambiguous changes and prevents automatic resurrection", () => {
  expect(resolveDelta(comparison.parse({ ...sample, local: { ...sample.local, deleted: true } }))).toBe(
    "MANUAL_REVIEW"
  );
  expect(resolveDelta(comparison.parse({ ...sample, remote: { ...sample.remote, deleted: true } }))).toBe(
    "APPLY_TOMBSTONE"
  );
});
it("treats adjacent busy slots as half-open and blocks overlap", () => {
  const candidate = { start: "2026-05-02T10:00:00Z", end: "2026-05-02T11:00:00Z" };
  const check = (start: string) =>
    resolveDelta(comparison.parse({ ...sample, candidate, busy: [{ start, end: "2026-05-02T12:00:00Z" }] }));
  expect(check(candidate.end)).toBe("ACCEPT_REMOTE");
  expect(check(candidate.start)).toBe("MANUAL_REVIEW");
});
it("distinguishes revoked access, expired cursor and retry exhaustion", () => {
  expect(retryPolicy(403, undefined, 2).action).toBe("REAUTHORIZE");
  expect(retryPolicy(410, undefined, 1).action).toBe("FULL_SYNC");
  expect(retryPolicy(429, 120, 4).delayMs).toBe(120000);
  expect(retryPolicy(503, 1, 8).action).toBe("OPERATOR_REVIEW");
});
