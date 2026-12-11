// Known-defect reproduction runner.
//
// Each case under tests/matches/defects/ asserts the CORRECT behaviour for a
// defect recorded in docs/phase0/matches-audit.md. The defect is reproduced
// when that exact assertion fails. This runner:
//
//   * runs every case as its own `node --test` process, so it can be executed
//     independently (`node --test tests/matches/defects/d03-....test.mjs`);
//   * requires tests=1, fail=1, pass=0, skip=0 and a failure that matches the
//     case's declared assertion (or SQLite constraint) — see
//     scripts/lib/matches-defect-classifier.mjs;
//   * rejects module-load failures, hook crashes, plain exceptions, timeouts,
//     crashes before the TAP summary, and unexpected passes;
//   * never marks a skipped, duplicated or empty run as reproduced.
//
// Exit code 0 means "every known defect is still reproducibly red", or the
// known-defect list is explicitly empty because every case has been fixed and
// moved to tests/matches/behavior/. It does not mean the product is correct.

import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CASES, describeExpectation } from "./lib/matches-defect-cases.mjs";
import { classifyOutcome } from "./lib/matches-defect-classifier.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RESULTS_DIR = path.join(ROOT, ".test-results");
const CASE_TIMEOUT_MS = 120_000;

const args = process.argv.slice(2);

if (args.includes("--list")) {
  if (CASES.length === 0) {
    console.log("No known defect cases: the list is empty. Fixed cases live in tests/matches/behavior/.");
    process.exit(0);
  }
  for (const item of CASES) {
    console.log(`${item.id}\t${item.audit}\t${item.file}\t${describeExpectation(item.expect)}`);
  }
  process.exit(0);
}

const only = args.filter((arg) => /^D-\d{2}$/.test(arg));
const selected = only.length
  ? CASES.filter((item) => only.includes(item.id))
  : CASES;

if (CASES.length === 0) {
  if (only.length) {
    console.error(`No known defect cases; requested case(s) not found: ${only.join(", ")}`);
    process.exit(2);
  }
  await mkdir(RESULTS_DIR, { recursive: true });
  const report = {
    checkedAt: new Date().toISOString(),
    nodeVersion: process.version,
    productionCalls: false,
    total: 0,
    reproduced: 0,
    rejected: [],
    cases: [],
    note: "Known-defect list is empty. Every declared defect is fixed and lives in tests/matches/behavior/.",
  };
  await writeFile(
    path.join(RESULTS_DIR, "matches-defects.json"),
    JSON.stringify(report, null, 2) + "\n",
  );
  console.log("");
  console.log("Matches known-defect reproduction");
  console.log("=================================");
  console.log("Known-defect list is empty: 0 open cases. No reproduction was claimed.");
  console.log("Fixed cases live in tests/matches/behavior/ and run with the green suite.");
  process.exit(0);
}

if (selected.length === 0) {
  console.error(`No matching defect cases for: ${only.join(", ")}`);
  process.exit(2);
}

function sanitizedEnv() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/API_KEY|_KEY$|TOKEN|SECRET|PASSWORD|CREDENTIAL|SITES_INTERNAL_BASE_URL|CLOUDFLARE/i.test(key)) {
      delete env[key];
    }
  }
  return {
    ...env,
    NO_COLOR: "1",
    FORCE_COLOR: "0",
    WRANGLER_WRITE_LOGS: "false",
    CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: "false",
    CLOUDFLARE_INCLUDE_PROCESS_ENV: "false",
  };
}

function runCase(testCase) {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      ["--test", "--test-reporter=tap", testCase.file],
      { cwd: ROOT, env: sanitizedEnv(), windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
    );
    let output = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, CASE_TIMEOUT_MS);

    for (const stream of [child.stdout, child.stderr]) {
      stream.on("data", (chunk) => {
        output += chunk.toString();
      });
    }
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ exitCode: null, output, timedOut, spawnError: error, signal: null });
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ exitCode: code, output, timedOut, spawnError: null, signal });
    });
  });
}

await mkdir(RESULTS_DIR, { recursive: true });

const outcomes = [];
for (const testCase of selected) {
  const started = Date.now();
  const result = await runCase(testCase);
  const verdict = classifyOutcome(result, testCase.expect);
  outcomes.push({
    ...testCase,
    ...verdict,
    exitCode: result.exitCode,
    durationMs: Date.now() - started,
  });
}

console.log("");
console.log("Matches known-defect reproduction");
console.log("=================================");
for (const outcome of outcomes) {
  const marker = outcome.status === "REPRODUCED" ? "RED (reproduced)" : outcome.status;
  console.log(`${outcome.id}  ${marker}  ${outcome.title}`);
  console.log(`      audit:    ${outcome.audit}`);
  console.log(`      test:     ${outcome.file}`);
  if (outcome.blocked) console.log(`      blocked:  ${outcome.blocked}`);
  console.log(`      expected: ${describeExpectation(outcome.expect)}`);
  console.log(
    `      actual:   ${outcome.reason} (${outcome.failure.code ?? "no code"}/${outcome.failure.failureType ?? "no type"}): ${outcome.detail}`,
  );
}

const reproduced = outcomes.filter((item) => item.status === "REPRODUCED").length;
const rejected = outcomes.filter((item) => item.status !== "REPRODUCED");

await writeFile(
  path.join(RESULTS_DIR, "matches-defects.json"),
  JSON.stringify({
    checkedAt: new Date().toISOString(),
    nodeVersion: process.version,
    productionCalls: false,
    total: outcomes.length,
    reproduced,
    rejected: rejected.map((item) => ({ id: item.id, status: item.status, reason: item.reason })),
    cases: outcomes.map((item) => ({
      id: item.id,
      audit: item.audit,
      status: item.status,
      blocked: item.blocked ?? null,
      reason: item.reason,
      expected: describeExpectation(item.expect),
      actual: item.detail,
      file: item.file,
      summary: item.summary,
      durationMs: item.durationMs,
    })),
  }, null, 2) + "\n",
);

console.log("");
console.log(`${reproduced}/${outcomes.length} known defects reproduced (red as expected).`);

if (rejected.length) {
  console.error("These cases did not prove the expected defect:");
  for (const item of rejected) {
    console.error(`  - ${item.id} (${item.status}/${item.reason}): ${item.detail}`);
  }
  console.error(
    "Do not weaken or skip the case. If the failure is unrelated (load error, hook crash, plain exception, timeout), fix the harness. If the defect is fixed, move the file to tests/matches/behavior/ and update scripts/lib/matches-defect-cases.mjs.",
  );
  process.exit(1);
}
