import { describe, expect, it } from "vitest";
import {
  createCloudEvent,
  createSseReadableStream,
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
  validateAcyclicDag,
  verifyHmacSignature,
} from "./alcalen-resilience";

describe("Alcalen Resilience, DAG, CloudEvents & SSE Primitives", () => {
  it("isolates sliding-window circuit breakers strictly per tenant (5 fails / 30s)", () => {
    let now = 10_000;
    const breaker = new TenantCircuitBreaker(5, 30_000, 30_000, () => now);

    for (let i = 0; i < 4; i += 1) {
      expect(breaker.recordFailure("tenant-a")).toBe(false);
    }
    expect(breaker.isOpen("tenant-a")).toBe(false);
    expect(breaker.recordFailure("tenant-a")).toBe(true);
    expect(breaker.isOpen("tenant-a")).toBe(true);
    // Tenant B remains completely unaffected
    expect(breaker.isOpen("tenant-b")).toBe(false);

    now += 31_000;
    expect(breaker.isOpen("tenant-a")).toBe(false);
  });

  it("enforces per-tenant adaptive token-bucket rate limits", () => {
    let now = 1_000;
    const limiter = new TenantTokenBucketLimiter(2, 1, () => now);

    expect(limiter.consume("tenant-a").allowed).toBe(true);
    expect(limiter.consume("tenant-a").allowed).toBe(true);
    const blocked = limiter.consume("tenant-a");
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    expect(limiter.consume("tenant-b").allowed).toBe(true);

    now += 2_000;
    expect(limiter.consume("tenant-a").allowed).toBe(true);
  });

  it("rejects cyclic DAGs via Kahn topological sort and accepts valid DAGs", () => {
    const valid = validateAcyclicDag(
      ["a", "b", "c"],
      [
        { from: "a", to: "b" },
        { from: "b", to: "c" },
      ]
    );
    expect(valid.valid).toBe(true);
    expect(valid.order).toEqual(["a", "b", "c"]);

    const cyclic = validateAcyclicDag(
      ["a", "b", "c"],
      [
        { from: "a", to: "b" },
        { from: "b", to: "c" },
        { from: "c", to: "a" },
      ]
    );
    expect(cyclic.valid).toBe(false);
    expect(cyclic.cycleNodes.length).toBe(3);
  });

  it("creates HMAC-SHA256 signed CloudEvents 1.0 envelopes and ReadableStream SSE frames", async () => {
    const secret = "alcalen-cloud-event-secret-key-2026-prod";
    const event = createCloudEvent({
      source: "/api/v2/alcalen/weighted",
      type: "com.meridian.r18.weighted_round_robin_sla_routing.v1",
      subject: "rec-1",
      tenantId: "team-1",
      data: { ok: true },
      signingSecret: secret,
    });
    expect(event.specversion).toBe("1.0");
    expect(event.signature).toHaveLength(64);

    const payload = JSON.stringify({
      specversion: event.specversion,
      id: event.id,
      source: event.source,
      type: event.type,
      subject: event.subject,
      time: event.time,
      tenantid: event.tenantid,
      data: event.data,
    });
    expect(verifyHmacSignature(payload, event.signature, secret)).toBe(true);
    expect(verifyHmacSignature(payload, "0".repeat(64), secret)).toBe(false);

    const stream = createSseReadableStream([{ event: "progress", id: "1", data: { step: 1 } }]);
    const text = await new Response(stream).text();
    expect(text).toContain("event: progress");
    expect(text).toContain('data: {"step":1}');
  });
});
