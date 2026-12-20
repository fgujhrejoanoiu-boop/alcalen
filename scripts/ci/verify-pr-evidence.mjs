#!/usr/bin/env node
import { readFileSync } from "node:fs";
import process from "node:process";
import { pathToFileURL } from "node:url";

const REQUIRED_PR_SECTIONS = [
  "## Summary",
  "## Tracker Reference",
  "## Verification Evidence",
  "## Negative-Case & Security Proof",
  "## Checklist",
];

const MASTER_TRACKER_IDS = [1, 2];

const FORBIDDEN_DIFF_PATTERNS = [
  {
    name: "skipped_or_focused_test",
    regex: /\b(?:it|test|describe)\.(?:skip|only)\s*\(/,
    message: "Skipped or focused tests (.skip / .only) are forbidden in added lines",
  },
  {
    name: "continue_on_error",
    regex: /continue-on-error\s*:\s*true/i,
    message: "continue-on-error: true is forbidden in CI workflows",
  },
  {
    name: "todo_or_fixme",
    regex: /\b(?:TODO|FIXME|HACK|XXX)\b/,
    message: "Unresolved TODO/FIXME markers are forbidden in production code",
  },
  {
    name: "spoofable_identity_header",
    regex: /["'`](?:x-actor-roles|x-actor-permissions)["'`]/i,
    message: "Spoofable identity headers (x-actor-roles/x-actor-permissions) must not be trusted",
  },
  {
    name: "weak_hash_algorithm",
    regex: /\b(?:fnv1a|2166136261|createHash\s*\(\s*["']md5["']\s*\))/i,
    message: "Non-cryptographic hashes (FNV-1a/MD5) are forbidden; use SHA-256/HMAC-SHA256/AES-256-GCM",
  },
];

const ALLOWED_DIFF_EXEMPT_FILES = [
  "scripts/ci/verify-pr-evidence.mjs",
  "scripts/ci/verify-pr-evidence.test.ts",
  "apps/api/v2/src/modules/alcalen/alcalen-auth.ts",
  "apps/api/v2/src/modules/alcalen/alcalen-db-auth.ts",
  "apps/api/v2/src/modules/alcalen/alcalen-auth.test.ts",
  "docs/engineering/",
  "ci/",
];

function validatePrBody(prBody) {
  const errors = [];
  if (typeof prBody !== "string" || prBody.trim().length === 0) {
    return ["PR body is empty"];
  }

  for (const section of REQUIRED_PR_SECTIONS) {
    if (!prBody.includes(section)) {
      errors.push(`Missing required PR section: ${section}`);
    }
  }

  for (const trackerId of MASTER_TRACKER_IDS) {
    const closeRegex = new RegExp(
      `\\b(?:close|closes|closed|fix|fixes|fixed|resolve|resolves|resolved)\\s+#${trackerId}\\b`,
      "i"
    );
    if (closeRegex.test(prBody)) {
      errors.push(
        `PR body must NOT auto-close master tracker #${trackerId}; use "Part of #${trackerId} (<FEATURE_IDs>)"`
      );
    }
  }

  if (!/negative|401|403|409|idor|conflict|fail-closed/i.test(prBody)) {
    errors.push("Missing negative-case / security proof details in PR body");
  }

  const unchecked = prBody.match(/^\s*-\s*\[\s\]\s+.+$/gm);
  if (unchecked && unchecked.length > 0) {
    errors.push(`PR checklist has ${unchecked.length} unchecked item(s)`);
  }

  return errors;
}

function validateDiffText(diffText) {
  const errors = [];
  if (typeof diffText !== "string" || diffText.trim().length === 0) {
    return errors;
  }

  let currentFile = "";
  const lines = diffText.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.startsWith("+++ b/")) {
      currentFile = line.slice(6).trim();
      continue;
    }
    if (!line.startsWith("+") || line.startsWith("+++")) {
      continue;
    }
    const isExempt = ALLOWED_DIFF_EXEMPT_FILES.some((prefix) => currentFile.startsWith(prefix));
    if (isExempt) {
      continue;
    }
    const addedContent = line.slice(1);
    const isTestFile = /(?:\.test|\.spec)\.[cm]?[jt]sx?$/.test(currentFile);
    for (const rule of FORBIDDEN_DIFF_PATTERNS) {
      if (rule.name === "spoofable_identity_header" && isTestFile) {
        continue;
      }
      if (rule.regex.test(addedContent)) {
        errors.push(`[${rule.name}] ${currentFile}: ${rule.message}`);
      }
    }
  }

  return errors;
}

function validateTestReport(report) {
  const errors = [];
  if (!report || typeof report !== "object") {
    return ["Test report JSON is missing or invalid"];
  }

  const total = Number(report.numTotalTests ?? 0);
  const passed = Number(report.numPassedTests ?? 0);
  const failed = Number(report.numFailedTests ?? 0);
  const pending = Number(report.numPendingTests ?? 0);
  const todo = Number(report.numTodoTests ?? 0);

  if (!Number.isFinite(total) || total <= 0) {
    errors.push("Test report must contain at least 1 executed test (numTotalTests > 0)");
  }
  if (failed > 0 || report.success === false) {
    errors.push(
      `Test report has failing tests (numFailedTests=${failed}, success=${String(report.success)})`
    );
  }
  if (pending > 0 || todo > 0) {
    errors.push(`Test report contains skipped/pending/todo tests (pending=${pending}, todo=${todo})`);
  }
  if (total > 0 && passed !== total) {
    errors.push(`Passed test count (${passed}) does not equal total test count (${total})`);
  }

  return errors;
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--pr-body" && argv[i + 1]) {
      args.prBodyFile = argv[i + 1];
      i += 1;
    } else if (arg === "--diff" && argv[i + 1]) {
      args.diffFile = argv[i + 1];
      i += 1;
    } else if (arg === "--test-report" && argv[i + 1]) {
      args.testReportFile = argv[i + 1];
      i += 1;
    }
  }
  return args;
}

function runCli(argv) {
  const args = parseArgs(argv);
  const allErrors = [];

  if (args.prBodyFile) {
    const body = readFileSync(args.prBodyFile, "utf8");
    allErrors.push(...validatePrBody(body));
  }
  if (args.diffFile) {
    const diff = readFileSync(args.diffFile, "utf8");
    allErrors.push(...validateDiffText(diff));
  }
  if (args.testReportFile) {
    const report = JSON.parse(readFileSync(args.testReportFile, "utf8"));
    allErrors.push(...validateTestReport(report));
  }

  if (!args.prBodyFile && !args.diffFile && !args.testReportFile) {
    allErrors.push("At least one of --pr-body, --diff, or --test-report must be provided");
  }

  return allErrors;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const errors = runCli(process.argv.slice(2));
  if (errors.length > 0) {
    console.error("Alcalen PR Evidence Gate FAILED:");
    for (const err of errors) {
      console.error(` - ${err}`);
    }
    process.exit(1);
  }
  console.log("Alcalen PR Evidence Gate PASSED.");
}

export { runCli, validateDiffText, validatePrBody, validateTestReport };
