// Declared expectations for every known-defect case.
//
// A case only counts as REPRODUCED when its failing assertion is the one this
// file expects. `expect.pattern` must match the assertion message, and
// `expect.constraint` must name the exact SQLite CHECK constraint. This keeps
// the reproduction runner from accepting unrelated failures (module load
// errors, crashed hooks, plain exceptions) as proof of a defect.
//
// Keep this list in sync with tests/matches/defects/. When a defect is fixed,
// move its test to tests/matches/behavior/ and delete the entry here.

export const CASES = [
  {
    id: "D-10",
    audit: "M-04",
    title: "only one of several season-overlapping requests is sent",
    file: "tests/matches/defects/d10-season-overlap.test.mjs",
    expect: {
      kind: "assertion",
      pattern: /both overlapping seasons must be requested/,
    },
  },
];

export function describeExpectation(expectation) {
  if (!expectation) return "no expectation declared";
  if (expectation.kind === "assertion") {
    return `AssertionError matching ${expectation.pattern}`;
  }
  if (expectation.kind === "sqlite") {
    return `SQLite CHECK constraint ${expectation.constraint}`;
  }
  return `unknown expectation ${JSON.stringify(expectation)}`;
}
