import * as primary from "../../apps/web/app/api/v2/alcalen/custom-domain-mailer/route";
import * as alias from "../../apps/web/app/api/v2/alcalen/custom-domain-white-label-mailer/route";
import { verifyFeatureRoutes } from "./feature-route-contract";

verifyFeatureRoutes(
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
  }
);
