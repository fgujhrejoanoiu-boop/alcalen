import { expect, vi } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/pre-booking-nda-gate/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/r33-pre-booking-nda-consent-gate/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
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
  },
  {
    "blocking an approval clears every confirmation field and denies reversal": async ({ create, patch }) => {
      const approved = await create();
      await patch(approved, { signedBeforeConfirm: true }, 400);
      const denied = await patch(approved, { status: "BLOCKED_UNSIGNED" });
      expect(JSON.parse(denied.payloadJson)).toMatchObject({
        approvalEvidence: null,
        consentAttestation: null,
        bookingConfirmationAllowed: false,
        bookingConfirmationBlocked: true,
        signedBeforeConfirm: false,
        signedIntake100Pct: false,
        padesProofDigest: null,
      });
      await patch(denied, { status: "ACTIVE" }, 409);
    },
    "does not expose approval after a grant is withdrawn": async ({ create, send }) => {
      const saved = await create();
      vi.stubEnv("ALCALEN_R33_APPROVALS", "[]");
      const endpoint = ["r33-pre-booking-nda-consent-gate", alias] as const;
      expect((await send(endpoint, "GET", undefined, "?id=" + saved.id)).status).toBe(404);
      expect((await (await send(endpoint, "GET")).json()).data).toEqual([]);
      expect(
        (await send(endpoint, "PATCH", { id: saved.id, expectedVersion: 1, status: "ACTIVE" })).status
      ).toBe(404);
    },
  }
);
