import { vi } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/exec-delegate-proxy/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/executive-delegate-proxy-scheduling/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
  "R18-F60",
  ["exec-delegate-proxy", primary],
  ["executive-delegate-proxy-scheduling", alias],
  {
    executiveUserId: "exec_cfo_01",
    delegateUserId: "ea_alex_02",
    r22DelegateTupleId: "r22_tuple_cfo_02",
    brandedEaInboxEmail: "cfo-office@acme.example",
    r38DraftProposalSlots: ["2026-12-22T15:00:00Z", "2026-12-22T17:00:00Z"],
  },
  {
    configure(tenantId) {
      vi.stubEnv(
        "ALCALEN_DELEGATE_GRANTS",
        JSON.stringify([
          {
            tenantId,
            actorId: "test-operator",
            executive: "exec_cfo_01",
            delegate: "ea_alex_02",
            tuple: "r22_tuple_cfo_02",
            expiresAt: new Date(Date.now() + 60000).toISOString(),
          },
        ])
      );
    },
    invalid: [
      [{ delegateUserId: "foreign" }, 403],
      [{ r22DelegateTupleId: "stale" }, 403],
      [{ executiveUserId: "other" }, 403],
    ],
  }
);
