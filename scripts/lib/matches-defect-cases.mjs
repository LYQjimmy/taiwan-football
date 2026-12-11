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
    id: "D-07",
    audit: "M-33",
    title: "503 degradation response keeps public cache headers",
    file: "tests/matches/defects/d07-public-503-cache.test.mjs",
    expect: {
      kind: "assertion",
      pattern: /expected no-store on a 503 response/,
    },
  },
  {
    id: "D-08",
    audit: "M-19",
    title: "last synced timestamp is global instead of per competition",
    file: "tests/matches/defects/d08-last-synced-per-competition.test.mjs",
    expect: {
      kind: "assertion",
      pattern: /LaLiga must report its own last sync/,
    },
  },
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
