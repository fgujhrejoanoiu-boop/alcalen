import * as primary from "../../apps/web/app/api/v2/alcalen/lightrag-graph/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/r42-lightrag-multi-hop-context-enrichment/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
  "R18-F28",
  ["lightrag-graph", primary],
  ["r42-lightrag-multi-hop-context-enrichment", alias],
  {
    queryText: "Enterprise renewal stakeholders for Acme Q4",
    seedEntityId: "acct:acme",
    entities: ["acct:acme", "deal:q4", "host:priya"],
    edges: [
      { source: "acct:acme", target: "deal:q4", relation: "OWNS", weight: 0.9 },
      { source: "deal:q4", target: "host:priya", relation: "ASSIGNED_TO", weight: 0.85 },
    ],
    maxHops: 2,
    queryLatencyMs: 92,
  },
  {
    invalid: [
      [{ seedEntityId: "foreign" }, 400],
      [{ edges: [{ source: "acct:acme", target: "unknown", relation: "OWNS" }] }, 400],
      [{ maxHops: 4 }, 400],
    ],
  }
);
