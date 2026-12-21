# Alcalen Verification Standard

Every PR targeting `cal-test-full` or `main` must pass all mandatory local and CI verification gates before merge:

1. **Formatting & Linting**: `biome check` with **0 errors and 0 warnings**.
2. **Strict Type Checking**: `tsc --noEmit --strict` with **0 errors** and zero `as any` escapes.
3. **Positive & Negative Tests**: 100% passing test suite emitting a JSON report (`numTotalTests > 0`, `numFailedTests === 0`, `numPendingTests === 0`, `numTodoTests === 0`).
4. **PR Evidence & Diff Policy**: `node scripts/ci/verify-pr-evidence.mjs` must pass against PR body, diff, and JSON test report.
5. **4-Layer Production Completeness**:
   - **Layer 1**: Normalized SQL/Prisma schema + typed repository with tenant isolation and optimistic locking.
   - **Layer 2**: Domain service using real cryptography (SHA-256 / HMAC-SHA256 / AES-256-GCM), server-measured latency, per-tenant degraded-mode sets, and deterministic fallback `< 500ms`.
   - **Layer 3**: Fail-closed API handlers routed through `apps/api/v2/src/modules/alcalen/alcalen-auth.ts`.
   - **Layer 4**: Accessible React UI component covering loading, empty, error, and healthy/degraded active states, plus positive and negative regression tests.
