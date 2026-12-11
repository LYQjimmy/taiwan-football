// Pure classifier for the known-defect reproduction runner.
//
// It takes the raw outcome of `node --test --test-reporter=tap <file>` plus the
// case's declared expectation and decides whether the failure is the expected
// proof of the defect. Everything that is not a deliberate, matching assertion
// failure (module load errors, crashed hooks, plain exceptions, timeouts,
// skipped/extra tests, crashes without a TAP summary) is rejected.
//
// Kept free of I/O so tests/matches/tools/defect-classifier.test.mjs can drive
// it directly with real and synthetic TAP output.

const SUMMARY_FIELDS = {
  tests: /^# tests (\d+)$/m,
  suites: /^# suites (\d+)$/m,
  pass: /^# pass (\d+)$/m,
  fail: /^# fail (\d+)$/m,
  cancelled: /^# cancelled (\d+)$/m,
  skipped: /^# skipped (\d+)$/m,
  todo: /^# todo (\d+)$/m,
};

// Diagnostics that mean the test file never ran the code under test. Node
// reports these with the same TAP shape as a plain failing test, so they must
// be filtered out explicitly.
const LOAD_OR_SYNTAX_DIAGNOSTIC =
  /ERR_MODULE_NOT_FOUND|ERR_UNKNOWN_FILE_EXTENSION|ERR_SYNTAX|Cannot find module|SyntaxError/;

export function normalizeTap(output) {
  return String(output ?? "").replace(/\r\n/g, "\n");
}

export function parseTapSummary(output) {
  const tap = normalizeTap(output);
  const summary = {};
  for (const [field, pattern] of Object.entries(SUMMARY_FIELDS)) {
    const match = tap.match(pattern);
    summary[field] = match ? Number(match[1]) : null;
  }
  return summary;
}

function tapField(tap, field) {
  const match = tap.match(new RegExp(`^ {2}${field}: '([^']*)'$`, "m"));
  return match ? match[1].replace(/\\'/g, "'") : null;
}

export function extractFailure(output) {
  const tap = normalizeTap(output);
  let text = "";
  const block = tap.match(/^ {2}error: \|-\n((?: {4}.*\n)+)/m);
  if (block) {
    text = block[1]
      .split("\n")
      .map((line) => line.replace(/^ {4}/, "").trimEnd())
      .join("\n")
      .trim();
  } else {
    const inline = tap.match(/^ {2}error: '(.*)'$/m);
    if (inline) text = inline[1];
  }

  return {
    failureType: tapField(tap, "failureType"),
    code: tapField(tap, "code"),
    name: tapField(tap, "name"),
    text,
  };
}

function firstLine(text) {
  return text.split("\n").map((line) => line.trim()).filter(Boolean)[0] ?? "";
}

function harness(reason, summary, failure, detail) {
  return { status: "HARNESS_ERROR", reason, summary, failure, detail };
}

function matchesExpectation(expectation, failure) {
  if (!expectation) return { ok: false, reason: "missing_expectation" };

  if (expectation.kind === "assertion") {
    if (failure.code !== "ERR_ASSERTION") {
      return {
        ok: false,
        reason: "failure_not_assertion",
        detail: `expected ERR_ASSERTION, received code=${failure.code ?? "none"} type=${failure.failureType ?? "none"}`,
      };
    }
    if (!expectation.pattern.test(failure.text)) {
      return {
        ok: false,
        reason: "assertion_mismatch",
        detail: `assertion did not match ${expectation.pattern}`,
      };
    }
    return { ok: true, reason: "expected_assertion" };
  }

  if (expectation.kind === "sqlite") {
    const expected = `CHECK constraint failed: ${expectation.constraint}`;
    // Both the error code and the exact message are required: a message alone
    // could come from a different driver or a hand-written throw, and a code
    // alone would accept any constraint.
    if (!(failure.code ?? "").startsWith("ERR_SQLITE")) {
      return {
        ok: false,
        reason: "failure_not_sqlite",
        detail: `expected an ERR_SQLITE* error code, received code=${failure.code ?? "none"}`,
      };
    }
    if (failure.text.trim() !== expected) {
      return {
        ok: false,
        reason: "sqlite_mismatch",
        detail: `expected exactly ${expected}, received ${JSON.stringify(failure.text.trim())}`,
      };
    }
    return { ok: true, reason: "expected_sqlite_constraint" };
  }

  return { ok: false, reason: "unknown_expectation_kind", detail: String(expectation.kind) };
}

/**
 * @param {{ exitCode: number|null, output: string, timedOut?: boolean, spawnError?: Error|null, signal?: string|null }} run
 * @param {{ kind: "assertion", pattern: RegExp } | { kind: "sqlite", constraint: string }} expectation
 */
export function classifyOutcome(run, expectation) {
  const summary = parseTapSummary(run.output);
  const failure = extractFailure(run.output);
  const tap = normalizeTap(run.output);

  if (run.spawnError) {
    return harness("spawn_error", summary, failure, run.spawnError.message);
  }

  if (run.timedOut) {
    return {
      status: "TIMEOUT",
      reason: "case_timeout",
      summary,
      failure,
      detail: "the test process did not finish before the runner timeout",
    };
  }

  if (summary.tests === null) {
    return harness(
      "no_test_summary",
      summary,
      failure,
      "no TAP summary was produced; the test file crashed before running",
    );
  }

  // Node reports a per-test timeout as a failure with `fail: 0`, so check for it
  // before the count assertions turn it into a generic harness error.
  if (
    failure.failureType === "testTimeoutFailure" ||
    /test timed out after \d+\s?ms/.test(failure.text)
  ) {
    return harness(
      "case_timeout",
      summary,
      failure,
      "the test timed out, which is not a reproduced assertion",
    );
  }

  if (run.exitCode === 0 || (summary.pass ?? 0) > 0) {
    return {
      status: "UNEXPECTED_PASS",
      reason: "tests_passed",
      summary,
      failure,
      detail: "the case passed; the defect may be fixed and the case must be promoted",
    };
  }

  // A reproduced defect must be an ordinary failing test run: exit code 1 and
  // no signal. A killed or crashed process (signal, null exit code) can leave a
  // TAP-looking summary behind, so it is never proof.
  if (run.signal) {
    return harness(
      "terminated_by_signal",
      summary,
      failure,
      `the test process was terminated by ${run.signal}`,
    );
  }

  if (run.exitCode === null) {
    return harness(
      "missing_exit_code",
      summary,
      failure,
      "the test process produced no exit code",
    );
  }

  if (run.exitCode !== 1) {
    return harness(
      "unexpected_exit_code",
      summary,
      failure,
      `expected the failing-test exit code 1, received ${run.exitCode}`,
    );
  }

  if (summary.tests !== 1 || summary.fail !== 1 || summary.pass !== 0) {
    return harness(
      "unexpected_counts",
      summary,
      failure,
      `expected tests=1, fail=1, pass=0; received tests=${summary.tests}, fail=${summary.fail}, pass=${summary.pass}`,
    );
  }

  if (summary.skipped !== 0 || summary.cancelled !== 0 || summary.todo !== 0) {
    return harness(
      "not_clean_run",
      summary,
      failure,
      `skipped=${summary.skipped}, cancelled=${summary.cancelled}, todo=${summary.todo}; a skipped or cancelled run proves nothing`,
    );
  }

  if (LOAD_OR_SYNTAX_DIAGNOSTIC.test(tap)) {
    return harness(
      "module_or_syntax_error",
      summary,
      failure,
      "the output contains a module-load or syntax diagnostic",
    );
  }

  if (failure.failureType !== "testCodeFailure") {
    return harness(
      "failure_not_assertion",
      summary,
      failure,
      `expected failureType=testCodeFailure, received ${failure.failureType ?? "none"}`,
    );
  }

  const match = matchesExpectation(expectation, failure);
  if (!match.ok) {
    return harness(match.reason, summary, failure, match.detail);
  }

  return {
    status: "REPRODUCED",
    reason: match.reason,
    summary,
    failure,
    detail: firstLine(failure.text),
  };
}
