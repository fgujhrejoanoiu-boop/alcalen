import { expect, it } from "vitest";
import { canAccessClinical, pseudonymizePatientReference as mask } from "./hipaa_prisma_repository";

it("refuses malformed, withdrawn, expired or foreign grants", () => {
  const grant = { tenantId: "t", actorId: "a", expiresAt: new Date(Date.now() + 60000).toISOString() };
  const data = JSON.stringify([grant]);
  expect(canAccessClinical("t", "a", data)).toBe(true);
  expect(canAccessClinical("t", "b", data)).toBe(false);
  expect(canAccessClinical("u", "a", data)).toBe(false);
  for (const raw of ["", "{", "[]", JSON.stringify([{ ...grant, expiresAt: new Date(0).toISOString() }])])
    expect(canAccessClinical("t", "a", raw)).toBe(false);
});
it("separates tenants and token boundaries", () => {
  expect(mask("t", "p", "s")).not.toEqual(mask("u", "p", "s"));
  expect(mask("t:a", "p", "s")).not.toEqual(mask("t", "a:p", "s"));
});
