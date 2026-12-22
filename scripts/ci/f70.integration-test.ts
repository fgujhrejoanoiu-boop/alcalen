import { Resolver } from "node:dns/promises";
import { expect, vi } from "vitest";
import * as primary from "../../apps/web/app/api/v2/alcalen/custom-domain-mailer/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/custom-domain-white-label-mailer/route";
import { runDurabilityChecks } from "./feature-durability";

runDurabilityChecks(
  "R18-F70",
  ["custom-domain-mailer", primary],
  ["custom-domain-white-label-mailer", alias],
  {
    bookingDomain: "book.acme-health.example",
    senderEmail: "scheduling@acme-health.example",
    dkimSelector: "alcalen1",
    spfVerified: true,
    dkimVerified: true,
    dmarcPolicy: "reject",
    tlsCertificateStatus: "ISSUED",
    smtpApiKeySecret: "smtp_live_secret_value_do_not_persist_99",
  },
  {
    invalid: [
      [{ bookingDomain: "book.other.example" }, 400],
      [{ dkimSelector: "s1\nheader" }, 400],
      [{ bookingDomain: "book.evilacme-health.example" }, 400],
    ],
  },
  {
    "requires both TXT names, revokes missing evidence and clears suspended credentials": async ({
      create,
      patch,
    }) => {
      const row = await create();
      const value = JSON.parse(row.payloadJson);
      expect(value.ownershipNames).toEqual([
        "_alcalen.book.acme-health.example",
        "_alcalen.acme-health.example",
      ]);
      expect(value.ownershipChallenge).toMatch(/^alcalen-verification=[a-f0-9]{64}$/);
      expect(value.deliverabilityReady).toBe(false);
      expect(value.dnsAttestationSignature).toBeNull();
      await patch(row, { dkimVerified: true }, 400);
      const dns = vi.spyOn(Resolver.prototype, "resolveTxt");
      try {
        dns.mockResolvedValueOnce([[value.ownershipChallenge]]).mockResolvedValueOnce([["wrong"]]);
        const partial = await patch(row, { verifyOwnership: true });
        expect(JSON.parse(partial.payloadJson).dnsAttestationSignature).toBeNull();
        dns.mockResolvedValue([[value.ownershipChallenge.slice(0, 23), value.ownershipChallenge.slice(23)]]);
        const approved = await patch(partial, { verifyOwnership: true });
        expect(dns).toHaveBeenCalledWith("_alcalen.book.acme-health.example.");
        expect(dns).toHaveBeenCalledWith("_alcalen.acme-health.example.");
        const proof = JSON.parse(approved.payloadJson);
        expect(proof.dnsAttestationSignature).toMatch(/^[a-f0-9]{64}$/);
        expect(Date.parse(proof.ownershipExpiresAt) - Date.parse(proof.ownershipCheckedAt)).toBe(900000);
        expect(proof.deliverabilityReady).toBe(false);
        dns.mockRejectedValueOnce(Object.assign(Error("Unavailable"), { code: "ETIMEOUT" }));
        await patch(approved, { verifyOwnership: true }, 503);
        dns.mockRejectedValue(Object.assign(Error("No record"), { code: "ENODATA" }));
        const removed = await patch(approved, { verifyOwnership: true });
        expect(JSON.parse(removed.payloadJson).dnsAttestationSignature).toBeNull();
        const suspended = await patch(removed, { status: "SUSPENDED" });
        expect(JSON.parse(suspended.payloadJson)).toMatchObject({
          smtpApiKeyEncryptedEnvelope: null,
          ownershipChallenge: null,
          smtpSecretHash: null,
        });
        await patch(suspended, { status: "ACTIVE" }, 409);
      } finally {
        dns.mockRestore();
      }
    },
  }
);
