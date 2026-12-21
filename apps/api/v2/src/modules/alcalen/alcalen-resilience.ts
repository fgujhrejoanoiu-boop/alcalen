import { createHash, createHmac, hkdfSync, randomUUID, timingSafeEqual } from "node:crypto";

/**
 * Per-tenant sliding-window circuit breaker (default: 5 failures within 30s).
 * Never shares state across tenants.
 */
class TenantCircuitBreaker {
  private readonly failureTimestamps = new Map<string, number[]>();
  private readonly openUntil = new Map<string, number>();

  constructor(
    private readonly failureThreshold = 5,
    private readonly windowMs = 30_000,
    private readonly cooldownMs = 30_000,
    private readonly nowMs: () => number = () => Date.now()
  ) {}

  isOpen(tenantId: string): boolean {
    const now = this.nowMs();
    const until = this.openUntil.get(tenantId);
    if (until !== undefined && now < until) {
      return true;
    }
    if (until !== undefined && now >= until) {
      this.openUntil.delete(tenantId);
    }
    return false;
  }

  recordFailure(tenantId: string): boolean {
    const now = this.nowMs();
    const cutoff = now - this.windowMs;
    const recent = (this.failureTimestamps.get(tenantId) ?? []).filter((ts) => ts >= cutoff);
    recent.push(now);
    this.failureTimestamps.set(tenantId, recent.slice(-this.failureThreshold));
    if (recent.length >= this.failureThreshold) {
      this.openUntil.set(tenantId, now + this.cooldownMs);
      return true;
    }
    return false;
  }

  recordSuccess(tenantId: string): void {
    this.failureTimestamps.delete(tenantId);
    this.openUntil.delete(tenantId);
  }

  forceOpen(tenantId: string, durationMs = this.cooldownMs): void {
    this.openUntil.set(tenantId, this.nowMs() + durationMs);
  }
}

interface RateLimitDecision {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

/**
 * Per-tenant adaptive token-bucket rate limiter returning 429 metadata on exhaustion.
 */
class TenantTokenBucketLimiter {
  private readonly buckets = new Map<string, { tokens: number; lastRefillMs: number }>();

  constructor(
    private readonly capacity = 60,
    private readonly refillPerSecond = 1,
    private readonly nowMs: () => number = () => Date.now()
  ) {}

  consume(tenantId: string, cost = 1): RateLimitDecision {
    const now = this.nowMs();
    const existing = this.buckets.get(tenantId) ?? {
      tokens: this.capacity,
      lastRefillMs: now,
    };
    const elapsedSeconds = Math.max(0, (now - existing.lastRefillMs) / 1000);
    const refilled = Math.min(this.capacity, existing.tokens + elapsedSeconds * this.refillPerSecond);

    if (refilled < cost) {
      this.buckets.set(tenantId, { tokens: refilled, lastRefillMs: now });
      const deficit = cost - refilled;
      const retryAfterSeconds = Math.max(1, Math.ceil(deficit / this.refillPerSecond));
      return { allowed: false, remaining: 0, retryAfterSeconds };
    }

    const nextTokens = refilled - cost;
    this.buckets.set(tenantId, { tokens: nextTokens, lastRefillMs: now });
    return {
      allowed: true,
      remaining: Math.floor(nextTokens),
      retryAfterSeconds: 0,
    };
  }
}

interface DagEdge {
  from: string;
  to: string;
}

interface DagValidationResult {
  valid: boolean;
  order: string[];
  cycleNodes: string[];
}

/**
 * Kahn's topological sort DAG cycle validator.
 * Rejects cyclic graphs deterministically (400 Bad Request).
 */
function validateAcyclicDag(nodes: readonly string[], edges: readonly DagEdge[]): DagValidationResult {
  if (nodes.length > 4096 || edges.length > 16384 || new Set(nodes).size !== nodes.length) {
    return { valid: false, order: [], cycleNodes: [] };
  }
  const inDegree = new Map<string, number>();
  const adjacency = new Map<string, string[]>();

  for (const node of nodes) {
    inDegree.set(node, 0);
    adjacency.set(node, []);
  }
  for (const edge of edges) {
    if (!inDegree.has(edge.from)) {
      inDegree.set(edge.from, 0);
      adjacency.set(edge.from, []);
    }
    if (!inDegree.has(edge.to)) {
      inDegree.set(edge.to, 0);
      adjacency.set(edge.to, []);
    }
    adjacency.get(edge.from)?.push(edge.to);
    inDegree.set(edge.to, (inDegree.get(edge.to) ?? 0) + 1);
  }

  const queue: string[] = [];
  for (const [node, deg] of Array.from(inDegree.entries())) {
    if (deg === 0) {
      queue.push(node);
    }
  }

  const order: string[] = [];
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const current = queue[cursor];
    if (current === undefined) {
      break;
    }
    order.push(current);
    for (const neighbor of adjacency.get(current) ?? []) {
      const nextDeg = (inDegree.get(neighbor) ?? 1) - 1;
      inDegree.set(neighbor, nextDeg);
      if (nextDeg === 0) {
        queue.push(neighbor);
      }
    }
  }

  const totalNodes = inDegree.size;
  if (order.length !== totalNodes) {
    const visited = new Set(order);
    const cycleNodes = Array.from(inDegree.keys()).filter((n) => !visited.has(n));
    return { valid: false, order: [], cycleNodes };
  }

  return { valid: true, order, cycleNodes: [] };
}

interface CloudEventEnvelope<T> {
  specversion: "1.0";
  id: string;
  source: string;
  type: string;
  subject: string;
  time: string;
  datacontenttype: "application/json";
  tenantid: string;
  data: T;
  signature: string;
}

function createCloudEvent<T>(params: {
  source: string;
  type: string;
  subject: string;
  tenantId: string;
  data: T;
  signingSecret: string;
  nowIso?: string;
}): CloudEventEnvelope<T> {
  const id = randomUUID();
  const time = params.nowIso ?? new Date().toISOString();
  const payload = JSON.stringify({
    specversion: "1.0",
    id,
    source: params.source,
    type: params.type,
    subject: params.subject,
    time,
    tenantid: params.tenantId,
    data: params.data,
  });
  const signature = createHmac("sha256", params.signingSecret).update(payload).digest("hex");
  return {
    specversion: "1.0",
    id,
    source: params.source,
    type: params.type,
    subject: params.subject,
    time,
    datacontenttype: "application/json",
    tenantid: params.tenantId,
    data: params.data,
    signature,
  };
}

function hmacSha256Hex(payload: string, secret: string): string {
  return createHmac("sha256", secret).update(payload, "utf8").digest("hex");
}

function verifyHmacSignature(payload: string, signatureHex: string, secret: string): boolean {
  const expected = createHmac("sha256", secret).update(payload).digest("hex");
  const expectedBuf = Buffer.from(expected, "utf8");
  const actualBuf = Buffer.from(signatureHex, "utf8");
  if (expectedBuf.length !== actualBuf.length) {
    return false;
  }
  return timingSafeEqual(expectedBuf, actualBuf);
}

function deriveHkdfKey(ikm: string, salt: string, info: string, lengthBytes = 32): Buffer {
  return Buffer.from(hkdfSync("sha256", ikm, salt, info, lengthBytes));
}

function computeAuditChecksum(input: unknown): string {
  return createHash("sha256").update(JSON.stringify(input), "utf8").digest("hex");
}

const PRIVATE_OR_LOCAL_IPV4_RE = /^(127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2\d|3[01])\.)/;

/**
 * Validates that an outbound URL uses HTTPS and does not target loopback,
 * link-local metadata (169.254.169.254), or RFC1918 private addresses (SSRF guard).
 */
function isHttpsSafeUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
      return false;
    }
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$|\.$/g, "");
    if (
      host === "localhost" ||
      host.endsWith(".localhost") ||
      host.endsWith(".local") ||
      host.includes(":") ||
      !host.includes(".") ||
      PRIVATE_OR_LOCAL_IPV4_RE.test(host)
    ) {
      return false;
    }
    return host.length > 0;
  } catch {
    return false;
  }
}

interface SseEventFrame {
  event: string;
  id?: string;
  data: unknown;
}

/**
 * Encodes structured progress events into a real ReadableStream (text/event-stream).
 */
function createSseReadableStream(frames: readonly SseEventFrame[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) {
        const lines: string[] = [];
        if (frame.id) {
          lines.push(`id: ${frame.id}`);
        }
        lines.push(`event: ${frame.event}`);
        lines.push(`data: ${JSON.stringify(frame.data)}`);
        controller.enqueue(encoder.encode(`${lines.join("\n")}\n\n`));
      }
      controller.close();
    },
  });
}

export {
  TenantCircuitBreaker,
  TenantTokenBucketLimiter,
  computeAuditChecksum,
  createCloudEvent,
  createSseReadableStream,
  deriveHkdfKey,
  hmacSha256Hex,
  isHttpsSafeUrl,
  validateAcyclicDag,
  verifyHmacSignature,
};
export type { CloudEventEnvelope, DagEdge, DagValidationResult, RateLimitDecision, SseEventFrame };
