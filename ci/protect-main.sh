#!/usr/bin/env bash
set -euo pipefail

REPO="${1:-fgujhrejoanoiu-boop/alcalen}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

echo "Applying Alcalen branch ruleset to ${REPO}..."
gh api \
  --method POST \
  -H "Accept: application/vnd.github+json" \
  "/repos/${REPO}/rulesets" \
  --input "${SCRIPT_DIR}/main-rules.json"
echo "Ruleset applied successfully."
