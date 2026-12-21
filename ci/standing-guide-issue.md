# Alcalen Standing Engineering & Verification Guide

All contributors and autonomous agents must adhere to the 4-layer production standard documented in:
- `docs/engineering/verification.md`
- `docs/engineering/incidents.md`
- `docs/engineering/controls.md`

## Mandatory Merge Gates
1. `Alcalen Policy` (PR template sections, checklist completion, tracker reference `Part of #1`/`Part of #2`, diff policy)
2. `Alcalen Verification Gate` (Biome 0 errors/0 warnings, strict TypeScript, 100% passing Vitest JSON report)
