// Known-defect reproduction runner.
//
// Each case under tests/matches/defects/ asserts the CORRECT behaviour for a
// defect recorded in docs/phase0/matches-audit.md. The defect is reproduced
// when that test fails. This runner:
//
//   * runs every case as its own `node --test` process, so it can be executed
//     independently (`node --test tests/matches/defects/d03-....test.mjs`);
//   * requires exactly one failing test and zero passing tests;
//   * fails the run when a case unexpectedly passes (the defect was fixed, so
//     the case must be promoted to a green regression test) or when the file
//     crashes before running any test (harness error);
//   * never marks a skipped or empty case as reproduced.
//
// Exit code 0 means "every known defect is still reproducibly red". It does
// not mean the product is correct.

import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RESULTS_DIR = path.join(ROOT, ".test-results");

const CASES = [
  {
    id: "D-01",
    audit: "M-27",
    title: "API-Football /leagues HTTP 200 + errors mislabelled as competition_missing",
    file: "tests/matches/defects/d01-leagues-errors-auth.test.mjs",
  },
  {
    id: "D-02",
    audit: "M-15, M-21",
    title: "football-data shortName diverges from API-Football name, forking teams and fixtures",
    file: "tests/matches/defects/d02-shortname-identity.test.mjs",
  },
  {
    id: "D-03",
    audit: "M-22",
    title: "36h window merges two distinct matches with different rounds",
    file: "tests/matches/defects/d03-dedup-36h-distinct-rounds.test.mjs",
  },
  {
    id: "D-04",
    audit: "M-21, M-22",
    title: "cross-provider postponement becomes a duplicate fixture",
    file: "tests/matches/defects/d04-postponement-cross-provider.test.mjs",
  },
  {
    id: "D-05",
    audit: "M-16",
    title: "non-Latin team names collapse to one canonical key and abort the batch",
    file: "tests/matches/defects/d05-non-latin-identity.test.mjs",
  },
  {
    id: "D-06",
    audit: "M-11",
    title: "missing provider keys still POST an all-failed payload and report ok",
    file: "tests/matches/defects/d06-missing-secret-no-post.test.mjs",
  },
  {
    id: "D-07",
    audit: "M-33",
    title: "503 degradation response keeps public cache headers",
    file: "tests/matches/defects/d07-public-503-cache.test.mjs",
  },
  {
    id: "D-08",
    audit: "M-19",
    title: "last synced timestamp is global instead of per competition",
    file: "tests/matches/defects/d08-last-synced-per-competition.test.mjs",
  },
  {
    id: "D-09",
    audit: "M-30",
    title: "partially failed multi-league competition is reported as succeeded",
    file: "tests/matches/defects/d09-wcq-partial-status.test.mjs",
  },
  {
    id: "D-10",
    audit: "M-04",
    title: "only one of several season-overlapping requests is sent",
    file: "tests/matches/defects/d10-season-overlap.test.mjs",
  },
];

const args = process.argv.slice(2);

if (args.includes("--list")) {
  for (const item of CASES) console.log(`${item.id}\t${item.audit}\t${item.file}`);
  process.exit(0);
}

const only = args.filter((arg) => /^D-\d{2}$/.test(arg));
const selected = only.length
  ? CASES.filter((item) => only.includes(item.id))
  : CASES;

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
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["--test", "--test-reporter=tap", testCase.file],
      { cwd: ROOT, env: sanitizedEnv(), windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
    );
    let output = "";
    for (const stream of [child.stdout, child.stderr]) {
      stream.on("data", (chunk) => {
        output += chunk.toString();
      });
    }
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, output }));
  });
}

function parseSummary(output) {
  const number = (pattern) => {
    const match = output.match(pattern);
    return match ? Number(match[1]) : null;
  };
  return {
    pass: number(/^# pass (\d+)$/m),
    fail: number(/^# fail (\d+)$/m),
    tests: number(/^# tests (\d+)$/m),
    skipped: number(/^# skipped (\d+)$/m),
  };
}

function firstFailureMessage(output) {
  const block = output.match(/^  error: \|-\n((?:    .*\n)+)/m);
  if (block) {
    const kept = [];
    for (const raw of block[1].split("\n")) {
      const line = raw.replace(/^ {4}/, "").trimEnd();
      const trimmed = line.trim();
      if (!trimmed) break;
      if (/^[+-] /.test(trimmed)) break;
      if (/^\^+$/.test(trimmed)) break;
      if (/^(expected|actual|operator):/.test(trimmed)) break;
      kept.push(trimmed);
      if (kept.length >= 2) break;
    }
    if (kept.length) return kept.join(" ");
  }
  const inline = output.match(/^  error: (['"])(.*)\1$/m);
  if (inline) return inline[2];
  const notOk = output.match(/^not ok \d+ - (.+)$/m);
  return notOk ? notOk[1] : "no failure captured";
}

function classify({ code, output }, expectedFailures = 1) {
  const summary = parseSummary(output);
  if (code === 0 || (summary.pass ?? 0) > 0) {
    return { status: "UNEXPECTED_PASS", summary, message: firstFailureMessage(output) };
  }
  if (summary.fail === expectedFailures && summary.pass === 0 && summary.skipped === 0) {
    return {
      status: "REPRODUCED",
      summary,
      message: firstFailureMessage(output),
    };
  }
  return {
    status: "HARNESS_ERROR",
    summary,
    message: `unexpected test counts (tests=${summary.tests}, pass=${summary.pass}, fail=${summary.fail}, skipped=${summary.skipped})`,
  };
}

await mkdir(RESULTS_DIR, { recursive: true });

const outcomes = [];
for (const testCase of selected) {
  const started = Date.now();
  const result = await runCase(testCase);
  const verdict = classify(result);
  outcomes.push({
    ...testCase,
    ...verdict,
    exitCode: result.code,
    durationMs: Date.now() - started,
  });
}

console.log("");
console.log("Matches known-defect reproduction");
console.log("=================================");
for (const outcome of outcomes) {
  const marker = outcome.status === "REPRODUCED" ? "RED (reproduced)" : outcome.status;
  console.log(`${outcome.id}  ${marker}  ${outcome.title}`);
  console.log(`      audit: ${outcome.audit}`);
  console.log(`      test:  ${outcome.file}`);
  console.log(`      why:   ${outcome.message}`);
}

const reproduced = outcomes.filter((item) => item.status === "REPRODUCED").length;
const fraudulent = outcomes.filter((item) => item.status !== "REPRODUCED");

await writeFile(
  path.join(RESULTS_DIR, "matches-defects.json"),
  JSON.stringify({
    checkedAt: new Date().toISOString(),
    nodeVersion: process.version,
    productionCalls: false,
    total: outcomes.length,
    reproduced,
    unexpected: fraudulent.map((item) => item.id),
    cases: outcomes.map((item) => ({
      id: item.id,
      audit: item.audit,
      status: item.status,
      file: item.file,
      message: item.message,
      summary: item.summary,
      durationMs: item.durationMs,
    })),
  }, null, 2) + "\n",
);

console.log("");
console.log(`${reproduced}/${outcomes.length} known defects reproduced (red as expected).`);

if (fraudulent.length) {
  console.error("These cases did not reproduce a failing test:");
  for (const item of fraudulent) {
    console.error(`  - ${item.id} (${item.status}): ${item.message}`);
  }
  console.error(
    "Do not weaken or skip the case. If the defect is fixed, move the file to tests/matches/behavior/ as a green regression test.",
  );
  process.exit(1);
}
