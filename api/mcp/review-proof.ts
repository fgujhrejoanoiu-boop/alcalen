import { createHmac } from "node:crypto";
import { verifyHmacSignature } from "../../apps/api/v2/src/modules/alcalen/alcalen-resilience";
import { AlcalenDomainInvariantError } from "../../apps/api/v2/src/modules/alcalen/alcalen-route-handler";

type Decision = {
  kind: "tool" | "plan";
  tenantId: string;
  id: string;
  expectedVersion: number;
  requesterId: string;
  reviewerId: string;
  operation: string;
  decision: "APPROVE" | "REJECT";
};
function reviewMessage(input: Decision, at: string) {
  return JSON.stringify([
    "alcalen.review.v1",
    input.kind,
    input.tenantId,
    input.id,
    input.expectedVersion,
    input.requesterId,
    input.reviewerId,
    input.operation,
    input.decision,
    at,
  ]);
}
function signReview(input: Decision, secret: string) {
  if (!input.requesterId || !input.reviewerId || input.reviewerId === input.requesterId)
    throw new AlcalenDomainInvariantError(
      403,
      "INDEPENDENT_REVIEW_REQUIRED",
      "A separate administrator must review this request"
    );
  const reviewedAt = new Date().toISOString();
  const decisionProof = createHmac("sha256", secret).update(reviewMessage(input, reviewedAt)).digest("hex");
  return { reviewedBy: input.reviewerId, reviewedAt, reviewedVersion: input.expectedVersion, decisionProof };
}
function verifyReview(input: Decision, reviewedAt: string, proof: string, secret: string) {
  return Boolean(
    input.requesterId &&
      input.reviewerId &&
      input.requesterId !== input.reviewerId &&
      verifyHmacSignature(reviewMessage(input, reviewedAt), proof, secret)
  );
}
export { signReview, verifyReview };
export type { Decision };
