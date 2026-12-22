import { generateKeyPairSync } from "node:crypto";
import { expect, vi } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/email-edge/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/r25-branded-email-edge-inbound-reply-pipe/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F26",
  ["email-edge", primary],
  ["r25-branded-email-edge-inbound-reply-pipe", alias],
  {
    brandDomain: "mail.acme.example",
    threadId: "thr-9001",
    fromAddress: "alerts@mail.acme.example",
    toAddress: "client@partner.example",
    subject: "Booking confirmation #9001",
    dkimSelector: "alcalen-k1",
    mtaStsMode: "enforce",
    enqueueLatencyMs: 64,
    relayNodes: ["edge-ingest", "dkim-signer", "mta-sts-relay", "mx-sink"],
    relayEdges: [
      { from: "edge-ingest", to: "dkim-signer" },
      { from: "dkim-signer", to: "mta-sts-relay" },
      { from: "mta-sts-relay", to: "mx-sink" },
    ],
  },
  {
    invalid: [
      [{ subject: "hi\r\nBcc: leaked@example.invalid" }, 400],
      [{ threadId: "mail@other.example" }, 400],
      [{ brandDomain: "foreign.invalid" }, 400],
    ],
  },
  {
    "generates real DKIM MIME in memory for one authorized sender without transmitting or retaining body or key":
      async ({ tenantId, send }) => {
        const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
        const pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
        const sender = {
          tenantId,
          selector: "acme",
          fromAddress: "booking@mail.acme.example",
          privateKey: pem,
        };
        const input = {
          fromAddress: sender.fromAddress,
          brandDomain: "mail.acme.example",
          threadId: "test-01",
          toAddress: "recipient@example.org",
          dkimSelector: "acme",
          subject: "Meeting update",
          messageText: "Private meeting content",
          enqueueLatencyMs: 4,
        };
        const post = (change = {}) => send(["email-edge", primary], "POST", { ...input, ...change });
        vi.stubEnv("ALCALEN_R25_SIGNERS", JSON.stringify([{ ...sender, tenantId: "another" }]));
        expect((await post()).status).toBe(403);
        vi.stubEnv("ALCALEN_R25_SIGNERS", JSON.stringify([{ ...sender, privateKey: "unusable" }]));
        expect((await post()).status).toBe(503);
        vi.stubEnv("ALCALEN_R25_SIGNERS", JSON.stringify([sender]));
        expect((await post({ privateKey: "injected" })).status).toBe(400);
        expect((await post({ dkimSelector: "other" })).status).toBe(403);
        expect((await post({ mtaStsMode: "testing" })).status).toBe(403);
        const res = await post();
        expect(res.status).toBe(201);
        const row = (await res.json()).data;
        expect(JSON.parse(row.payloadJson)).toMatchObject({
          transmitted: false,
          deliveryState: "SIGNED_PREVIEW",
          dkim: {
            signed: true,
            algorithm: "rsa-sha256",
            mimeSha256: expect.stringMatching(/^[0-9a-f]{64}$/),
          },
        });
        expect(row.payloadJson).not.toContain(input.messageText);
        expect(row.payloadJson).not.toContain("PRIVATE KEY");
        expect((await post({ messageText: "Changed body" })).status).toBe(409);
        vi.stubEnv("ALCALEN_R25_SIGNERS", "[]");
        expect((await post()).status).toBe(403);
      },
    "protects provider outcomes and recalculates enqueue compliance": async ({ create, patch }) => {
      const row = await create();
      await patch(row, { status: "BOUNCED" }, 400);
      await patch(row, { status: "DELIVERED" }, 400);
      const fast = await patch(row, { enqueueLatencyMs: 119 });
      expect(JSON.parse(fast.payloadJson).slaCompliant).toBe(true);
      const slow = await patch(fast, { enqueueLatencyMs: 120 });
      expect(JSON.parse(slow.payloadJson).slaCompliant).toBe(false);
    },
  }
);
