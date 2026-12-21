import { expect, it } from "vitest";
import { signInboundReplyToken, verifyInboundReplyToken } from "./r25_email_edge_prisma_repository";

it("binds inbound replies to the tenant, thread, domain and signing key", () => {
  const request = {
    tenantId: "tenant",
    threadId: "thread",
    brandDomain: "mail.example.org",
    signingSecret: "secret",
  };
  const signed = { ...request, ...signInboundReplyToken(request) };
  expect(verifyInboundReplyToken(signed)).toBe(true);
  for (const changed of [
    { threadId: "t" },
    { tenantId: "other" },
    { brandDomain: "example.org" },
    { signingSecret: "revoked" },
    { hmacSignature: "f".repeat(23) },
  ])
    expect(verifyInboundReplyToken({ ...signed, ...changed })).toBe(false);
});
