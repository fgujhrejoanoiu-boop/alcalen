# Alcalen Security & Governance Controls

- **Authentication & Tenant Isolation**: All Alcalen API v2 endpoints enforce `enforceAlcalenAuth` (`apps/api/v2/src/modules/alcalen/alcalen-auth.ts`), returning `401` on missing/invalid/spoofed credentials and `403` on `TENANT_MISMATCH`, `TENANT_HEADER_MISMATCH`, or `FORBIDDEN_ROLE`, with `Cache-Control: no-store`.
- **Least-Privilege CI**: `.github/workflows/alcalen-verification-gate.yml` runs with `permissions: contents: read`, SHA-pinned actions, `step-security/harden-runner`, explicit `timeout-minutes`, and zero `pull_request_target`.
- **Branch Protection**: `ci/main-rules.json` and `ci/protect-main.sh` require `Alcalen Policy` and `Alcalen Verification Gate` status checks, linear history, and disallow force-pushes.
