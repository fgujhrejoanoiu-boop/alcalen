#!/usr/bin/env bash
set -euo pipefail

REPO="${1:-fgujhrejoanoiu-boop/alcalen}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

gh issue create \
  --repo "${REPO}" \
  --title "Standing Engineering & Verification Guide" \
  --body-file "${SCRIPT_DIR}/standing-guide-issue.md"
