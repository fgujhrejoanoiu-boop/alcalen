import * as primary from "../../apps/web/app/api/v2/alcalen/email-edge/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/r25-branded-email-edge-inbound-reply-pipe/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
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
  }
);
