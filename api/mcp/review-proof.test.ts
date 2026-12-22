import { randomBytes } from "node:crypto";
import { expect, it } from "vitest";
import { type Decision, signReview, verifyReview } from "./review-proof";

it("binds each reviewer to one operation, tenant, decision, version and instant", () => {
  const key = randomBytes(32).toString("hex");
  const input: Decision = {
    kind: "tool",
    tenantId: "tenant-a",
    id: "request-a",
    expectedVersion: 3,
    requesterId: "a",
    reviewerId: "b",
    operation: "digest",
    decision: "APPROVE",
  };
  const { reviewedAt, decisionProof } = signReview(input, key);
  expect(verifyReview(input, reviewedAt, decisionProof, key)).toBe(true);
  const changed: Partial<Decision>[] = [
    { requesterId: "other" },
    { id: "request-b" },
    { expectedVersion: 2 },
    { tenantId: "b" },
    { kind: "plan" },
    { reviewerId: "other" },
    { decision: "REJECT" },
    { operation: "other" },
  ];
  for (const fields of changed)
    expect(verifyReview({ ...input, ...fields }, reviewedAt, decisionProof, key)).toBe(false);
  expect(verifyReview(input, "2020-01-01", decisionProof, key)).toBe(false);
  expect(verifyReview(input, reviewedAt, decisionProof, "wrong")).toBe(false);
  expect(() => signReview({ ...input, reviewerId: "a" }, key)).toThrow("separate administrator");
});
