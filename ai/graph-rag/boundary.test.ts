import { expect, it } from "vitest";
import { r42LightragCreateSchema as create } from "./r42_lightrag_prisma_repository";

const valid = {
  queryText: "Enterprise renewal stakeholders for Acme Q4",
  seedEntityId: "acct:acme",
  entities: ["acct:acme", "deal:q4", "host:priya"],
  edges: [
    { source: "acct:acme", target: "deal:q4", relation: "OWNS", weight: 0.9 },
    { source: "deal:q4", target: "host:priya", relation: "ASSIGNED_TO", weight: 0.85 },
  ],
  maxHops: 2,
  queryLatencyMs: 92,
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([
  { seedEntityId: "foreign" },
  { edges: [{ source: "acct:acme", target: "unknown", relation: "OWNS" }] },
  { maxHops: 4 },
])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
