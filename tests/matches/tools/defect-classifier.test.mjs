// Unit tests for the known-defect classifier.
//
// The classifier is the only thing standing between a genuine repro and a
// false "REPRODUCED", so it is tested in both directions: real assertion
// failures and the declared SQLite constraint must be accepted, while module
// load failures, hook crashes, plain exceptions, timeouts, skipped/extra tests
// and crashes without a TAP summary must be rejected.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { CASES } from "../../../scripts/lib/matches-defect-cases.mjs";
import {
  classifyOutcome,
  extractFailure,
  parseTapSummary,
} from "../../../scripts/lib/matches-defect-classifier.mjs";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);

function summaryBlock(overrides = {}) {
  const values = {
    tests: 1,
    pass: 0,
    fail: 1,
    cancelled: 0,
    skipped: 0,
    todo: 0,
    ...overrides,
  };
  return [
    "1..1",
    `# tests ${values.tests}`,
    "# suites 0",
    `# pass ${values.pass}`,
    `# fail ${values.fail}`,
    `# cancelled ${values.cancelled}`,
    `# skipped ${values.skipped}`,
    `# todo ${values.todo}`,
  ].join("\n");
}

function assertionTap(message, { code = "ERR_ASSERTION", summary = {}, extra = "" } = {}) {
  return [
    "TAP version 13",
    "# Subtest: sample case",
    "not ok 1 - sample case",
    "  ---",
    "  duration_ms: 1",
    "  type: 'test'",
    "  location: 'sample.test.mjs:1:1'",
    "  failureType: 'testCodeFailure'",
    "  error: |-",
    `    ${message}`,
    "    ",
    "    1 !== 2",
    "    ",
    `  code: '${code}'`,
    "  name: 'AssertionError'",
    "  ...",
    extra,
    summaryBlock(summary),
  ].filter((line) => line !== "").join("\n");
}

function inlineErrorTap(message, { code, failureType = "testCodeFailure", summary = {}, extra = "" } = {}) {
  return [
    "TAP version 13",
    "# Subtest: sample case",
    "not ok 1 - sample case",
    "  ---",
    "  duration_ms: 1",
    "  type: 'test'",
    `  failureType: '${failureType}'`,
    `  error: '${message}'`,
    `  code: '${code}'`,
    "  ...",
    extra,
    summaryBlock(summary),
  ].filter((line) => line !== "").join("\n");
}

const EXPECT_AUTH = {
  kind: "assertion",
  pattern: /cmp_premier_league reported provider_competition_missing instead of provider_auth/,
};

const EXPECT_SQLITE = { kind: "sqlite", constraint: "fixtures_distinct_teams_check" };

/* ------------------------------- positive -------------------------------- */

test("accepts the declared assertion failure", () => {
  const verdict = classifyOutcome(
    {
      exitCode: 1,
      output: assertionTap(
        "cmp_premier_league reported provider_competition_missing instead of provider_auth",
      ),
    },
    EXPECT_AUTH,
  );
  assert.equal(verdict.status, "REPRODUCED");
  assert.equal(verdict.reason, "expected_assertion");
  assert.match(verdict.detail, /reported provider_competition_missing/);
});

test("accepts the declared SQLite constraint failure", () => {
  const verdict = classifyOutcome(
    {
      exitCode: 1,
      output: inlineErrorTap(
        "CHECK constraint failed: fixtures_distinct_teams_check",
        { code: "ERR_SQLITE_ERROR" },
      ),
    },
    EXPECT_SQLITE,
  );
  assert.equal(verdict.status, "REPRODUCED");
  assert.equal(verdict.reason, "expected_sqlite_constraint");
});

test("accepts a real TAP assertion block and ignores the diff lines", () => {
  const output = [
    "TAP version 13",
    "# Subtest: sample case",
    "not ok 1 - sample case",
    "  ---",
    "  failureType: 'testCodeFailure'",
    "  error: |-",
    "    Bayern Munich and Borussia Dortmund must each be stored once",
    "",
    "    4 !== 2",
    "",
    "  code: 'ERR_ASSERTION'",
    "  name: 'AssertionError'",
    "  expected: 2",
    "  actual: 4",
    "  operator: 'strictEqual'",
    "  ...",
    summaryBlock(),
  ].join("\n");

  const verdict = classifyOutcome(
    { exitCode: 1, output },
    { kind: "assertion", pattern: /must each be stored once/ },
  );
  assert.equal(verdict.status, "REPRODUCED");
  assert.equal(verdict.detail, "Bayern Munich and Borussia Dortmund must each be stored once");
});

/* ------------------------------- negative -------------------------------- */

test("rejects an unexpected pass (exit code 0)", () => {
  const verdict = classifyOutcome(
    { exitCode: 0, output: summaryBlock({ pass: 1, fail: 0 }) },
    EXPECT_AUTH,
  );
  assert.equal(verdict.status, "UNEXPECTED_PASS");
});

test("rejects any passing test even when another one fails", () => {
  const verdict = classifyOutcome(
    {
      exitCode: 1,
      output: assertionTap("cmp_premier_league reported provider_competition_missing instead of provider_auth", {
        summary: { tests: 2, pass: 1, fail: 1 },
      }),
    },
    EXPECT_AUTH,
  );
  assert.equal(verdict.status, "UNEXPECTED_PASS");
});

test("rejects a crash without a TAP summary", () => {
  const verdict = classifyOutcome({ exitCode: 1, output: "Segmentation fault" }, EXPECT_AUTH);
  assert.equal(verdict.status, "HARNESS_ERROR");
  assert.equal(verdict.reason, "no_test_summary");
});

test("rejects an extra test in the file", () => {
  const verdict = classifyOutcome(
    {
      exitCode: 1,
      output: assertionTap("cmp_premier_league reported provider_competition_missing instead of provider_auth", {
        summary: { tests: 2, pass: 0, fail: 1 },
      }),
    },
    EXPECT_AUTH,
  );
  assert.equal(verdict.status, "HARNESS_ERROR");
  assert.equal(verdict.reason, "unexpected_counts");
});

test("rejects a run that also skipped a test", () => {
  const verdict = classifyOutcome(
    {
      exitCode: 1,
      output: assertionTap("cmp_premier_league reported provider_competition_missing instead of provider_auth", {
        summary: { skipped: 1 },
      }),
    },
    EXPECT_AUTH,
  );
  assert.equal(verdict.status, "HARNESS_ERROR");
  assert.equal(verdict.reason, "not_clean_run");
});

test("rejects a module load failure even with fail=1, pass=0, skip=0", () => {
  const output = [
    "TAP version 13",
    "# node:internal/modules/esm/resolve:272",
    "# Error [ERR_MODULE_NOT_FOUND]: Cannot find module 'missing-module.mjs'",
    "# Node.js v24.0.0",
    "# Subtest: d01.test.mjs",
    "not ok 1 - d01.test.mjs",
    "  ---",
    "  failureType: 'testCodeFailure'",
    "  exitCode: 1",
    "  signal: ~",
    "  error: 'test failed'",
    "  code: 'ERR_TEST_FAILURE'",
    "  ...",
    summaryBlock(),
  ].join("\n");

  const verdict = classifyOutcome({ exitCode: 1, output }, EXPECT_AUTH);
  assert.equal(verdict.status, "HARNESS_ERROR");
  assert.equal(verdict.reason, "module_or_syntax_error");
});

test("rejects a syntax error in the test file", () => {
  const output = [
    "TAP version 13",
    "# SyntaxError: Unexpected token '='",
    "# Subtest: d01.test.mjs",
    "not ok 1 - d01.test.mjs",
    "  ---",
    "  failureType: 'testCodeFailure'",
    "  error: 'test failed'",
    "  code: 'ERR_TEST_FAILURE'",
    "  ...",
    summaryBlock(),
  ].join("\n");

  const verdict = classifyOutcome({ exitCode: 1, output }, EXPECT_AUTH);
  assert.equal(verdict.status, "HARNESS_ERROR");
  assert.equal(verdict.reason, "module_or_syntax_error");
});

test("rejects a crashed before hook", () => {
  const output = inlineErrorTap("hook blew up", {
    code: "ERR_TEST_FAILURE",
    failureType: "hookFailed",
  });
  const verdict = classifyOutcome({ exitCode: 1, output }, EXPECT_AUTH);
  assert.equal(verdict.status, "HARNESS_ERROR");
  assert.equal(verdict.reason, "failure_not_assertion");
});

test("rejects a plain thrown Error", () => {
  const output = inlineErrorTap("plain boom", { code: "ERR_TEST_FAILURE" });
  const verdict = classifyOutcome({ exitCode: 1, output }, EXPECT_AUTH);
  assert.equal(verdict.status, "HARNESS_ERROR");
  assert.equal(verdict.reason, "failure_not_assertion");
});

test("rejects an assertion whose message does not match the declared defect", () => {
  const verdict = classifyOutcome(
    {
      exitCode: 1,
      output: assertionTap("some other assertion failed"),
    },
    EXPECT_AUTH,
  );
  assert.equal(verdict.status, "HARNESS_ERROR");
  assert.equal(verdict.reason, "assertion_mismatch");
});

test("rejects a different SQLite constraint", () => {
  const verdict = classifyOutcome(
    {
      exitCode: 1,
      output: inlineErrorTap("CHECK constraint failed: some_other_check", {
        code: "ERR_SQLITE_ERROR",
      }),
    },
    EXPECT_SQLITE,
  );
  assert.equal(verdict.status, "HARNESS_ERROR");
  assert.equal(verdict.reason, "sqlite_mismatch");
});

test("rejects a non-SQLite failure for a SQLite expectation", () => {
  const verdict = classifyOutcome(
    {
      exitCode: 1,
      output: inlineErrorTap("database is locked", { code: "ERR_SQLITE_BUSY" }),
    },
    EXPECT_SQLITE,
  );
  assert.equal(verdict.status, "HARNESS_ERROR");
  assert.equal(verdict.reason, "sqlite_mismatch");
});

test("rejects a node test timeout", () => {
  const output = inlineErrorTap("test timed out after 300ms", {
    code: "ERR_TEST_FAILURE",
    failureType: "testTimeoutFailure",
    summary: { pass: 0, fail: 0, cancelled: 1 },
  });
  const verdict = classifyOutcome({ exitCode: 1, output }, EXPECT_AUTH);
  assert.equal(verdict.status, "HARNESS_ERROR");
  assert.equal(verdict.reason, "case_timeout");
});

test("rejects a SQLite-looking message without an ERR_SQLITE code", () => {
  const verdict = classifyOutcome(
    {
      exitCode: 1,
      output: inlineErrorTap("CHECK constraint failed: fixtures_distinct_teams_check", {
        code: "ERR_ASSERTION",
      }),
    },
    EXPECT_SQLITE,
  );
  assert.equal(verdict.status, "HARNESS_ERROR");
  assert.equal(verdict.reason, "failure_not_sqlite");
});

test("rejects a superset constraint name", () => {
  const verdict = classifyOutcome(
    {
      exitCode: 1,
      output: inlineErrorTap(
        "CHECK constraint failed: fixtures_distinct_teams_check_extra",
        { code: "ERR_SQLITE_ERROR" },
      ),
    },
    EXPECT_SQLITE,
  );
  assert.equal(verdict.status, "HARNESS_ERROR");
  assert.equal(verdict.reason, "sqlite_mismatch");
});

test("rejects a run killed by a signal even with exit code 1", () => {
  const verdict = classifyOutcome(
    {
      exitCode: 1,
      signal: "SIGKILL",
      output: assertionTap(
        "cmp_premier_league reported provider_competition_missing instead of provider_auth",
      ),
    },
    EXPECT_AUTH,
  );
  assert.equal(verdict.status, "HARNESS_ERROR");
  assert.equal(verdict.reason, "terminated_by_signal");
});

test("rejects a null exit code", () => {
  const verdict = classifyOutcome(
    {
      exitCode: null,
      output: assertionTap(
        "cmp_premier_league reported provider_competition_missing instead of provider_auth",
      ),
    },
    EXPECT_AUTH,
  );
  assert.equal(verdict.status, "HARNESS_ERROR");
  assert.equal(verdict.reason, "missing_exit_code");
});

test("rejects an unexpected non-zero exit code", () => {
  const verdict = classifyOutcome(
    {
      exitCode: 2,
      output: assertionTap(
        "cmp_premier_league reported provider_competition_missing instead of provider_auth",
      ),
    },
    EXPECT_AUTH,
  );
  assert.equal(verdict.status, "HARNESS_ERROR");
  assert.equal(verdict.reason, "unexpected_exit_code");
});

test("rejects a case killed by the runner timeout", () => {
  const verdict = classifyOutcome({ exitCode: null, output: "", timedOut: true }, EXPECT_AUTH);
  assert.equal(verdict.status, "TIMEOUT");
  assert.equal(verdict.reason, "case_timeout");
});

test("rejects a spawn failure", () => {
  const verdict = classifyOutcome(
    {
      exitCode: null,
      output: "",
      spawnError: new Error("spawn EACCES"),
    },
    EXPECT_AUTH,
  );
  assert.equal(verdict.status, "HARNESS_ERROR");
  assert.equal(verdict.reason, "spawn_error");
});

/* ------------------------------ utilities -------------------------------- */

test("parses and extracts TAP fields", () => {
  const output = assertionTap(
    "cmp_premier_league reported provider_competition_missing instead of provider_auth",
  );
  assert.deepEqual(parseTapSummary(output), {
    tests: 1,
    suites: 0,
    pass: 0,
    fail: 1,
    cancelled: 0,
    skipped: 0,
    todo: 0,
  });
  const failure = extractFailure(output);
  assert.equal(failure.code, "ERR_ASSERTION");
  assert.equal(failure.failureType, "testCodeFailure");
  assert.match(failure.text, /reported provider_competition_missing/);
});

test("the known-defect list is empty and reported explicitly", () => {
  assert.deepEqual(CASES, []);
  // Fixed defects now live in tests/matches/behavior/.
  for (const id of [
    "D-01", "D-02", "D-03", "D-04", "D-05",
    "D-06", "D-07", "D-08", "D-09", "D-10",
  ]) {
    assert.equal(CASES.some((item) => item.id === id), false, id);
  }

  const result = spawnSync(
    process.execPath,
    ["scripts/check-matches-defects.mjs"],
    { cwd: ROOT, encoding: "utf8", windowsHide: true },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Known-defect list is empty: 0 open cases/);
  assert.doesNotMatch(result.stdout, /reproduced \(red as expected\)/);

  const report = JSON.parse(readFileSync(
    path.join(ROOT, ".test-results", "matches-defects.json"),
    "utf8",
  ));
  assert.equal(report.total, 0);
  assert.equal(report.reproduced, 0);
  assert.deepEqual(report.cases, []);
  assert.match(report.note, /list is empty/i);
});
