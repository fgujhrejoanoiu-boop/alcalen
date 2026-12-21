import { vi } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/pre-booking-nda-gate/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/r33-pre-booking-nda-consent-gate/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
  "R18-F56",
  ["pre-booking-nda-gate", primary],
  ["r33-pre-booking-nda-consent-gate", alias],
  {
    bookingId: "bk_signet_01",
    inviteeEmail: "counsel@client.example",
    r33EnvelopeId: "env_r33_7788",
    signedBeforeConfirm: true,
    padesSignerCertificateThumbprint: "cert_thumbprint_abc12345",
  },
  {
    configure(tenantId) {
      vi.stubEnv(
        "ALCALEN_R33_APPROVALS",
        JSON.stringify([
          {
            tenantId,
            bookingId: "bk_signet_01",
            email: "counsel@client.example",
            envelope: "env_r33_7788",
            thumbprint: "cert_thumbprint_abc12345",
            expiresAt: new Date(Date.now() + 60000).toISOString(),
          },
        ])
      );
    },
    invalid: [
      [{ r33EnvelopeId: "env_forged" }, 403],
      [{ inviteeEmail: "other@client.example" }, 403],
    ],
    excluded: ["counsel@client.example"],
  }
);
