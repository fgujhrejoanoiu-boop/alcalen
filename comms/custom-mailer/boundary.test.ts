import { expect, it } from "vitest";
import { customDomainMailerCreateSchema as create } from "./custom_domain_whitelabel_mailer_prisma_repository";

const valid = {
  bookingDomain: "book.acme-health.example",
  senderEmail: "scheduling@acme-health.example",
  dkimSelector: "alcalen1",
  spfVerified: true,
  dkimVerified: true,
  dmarcPolicy: "reject",
  tlsCertificateStatus: "ISSUED",
  smtpApiKeySecret: "smtp_live_secret_value_do_not_persist_99",
};
it("accepts a well-formed request before checking boundary cases", () => {
  expect(create.safeParse(valid).success).toBe(true);
});
it.each([
  { bookingDomain: "book.other.example" },
  { dkimSelector: "s1\nheader" },
  { bookingDomain: "book.evilacme-health.example" },
])("refuses invalid fields %j", (patch) => {
  expect(create.safeParse({ ...valid, ...patch }).success).toBe(false);
});
