# Alcalen Engineering Incident & Defect Prevention Log

## Systemic Defects Prevented by Phase 0 Gate
1. **Spoofable Identity Headers**: Trusting raw `x-actor-roles` or `x-actor-permissions` headers enables trivial privilege escalation. Prevented by `alcalen-auth.ts` (fail-closed Bearer/API-key verification) and `verify-pr-evidence.mjs`.
2. **Weak / Non-Cryptographic Checksums**: Using FNV-1a or MD5 for audit checksums or integrity digests undermines tamper detection. Prevented by diff policy requiring SHA-256 / HMAC-SHA256 / AES-256-GCM.
3. **Accidental Master Tracker Auto-Close**: Writing `Closes #1` or `Fixes #2` prematurely closes multi-feature tracking issues. Prevented by `verify-pr-evidence.mjs` enforcing `Part of #1` / `Part of #2`.
4. **Silent CI Failures & Skipped Tests**: Using `continue-on-error: true` or `.skip`/`.only` hides regressions. Blocked fail-closed in CI and diff validation.
5. **Cross-Tenant Degraded-Mode Bleed**: Global boolean degraded flags leak state between tenants. Prevented by per-tenant degraded-mode sets keyed by `tenantId`.
