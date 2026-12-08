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
    id: "D-01",
    audit: "M-27",
    title: "API-Football /leagues HTTP 200 + errors mislabelled as competition_missing",
    file: "tests/matches/defects/d01-leagues-errors-auth.test.mjs",
    expect: {
      kind: "assertion",
      pattern: /reported provider_competition_missing instead of provider_auth/,
    },
  },
  {
    id: "D-02",
    audit: "M-15, M-21",
    title: "football-data shortName diverges from API-Football name, forking teams and fixtures",
    file: "tests/matches/defects/d02-shortname-identity.test.mjs",
    expect: {
      kind: "assertion",
      pattern: /Bayern Munich and Borussia Dortmund must each be stored once/,
    },
  },
  {
    id: "D-03",
    audit: "M-22",
    title: "36h window merges two distinct matches with different rounds",
    file: "tests/matches/defects/d03-dedup-36h-distinct-rounds.test.mjs",
    expect: {
      kind: "assertion",
      pattern: /matches with different rounds must never be merged by kickoff proximity alone/,
    },
  },
  {
    id: "D-04",
    audit: "M-21, M-22",
    title: "cross-provider postponement becomes a duplicate fixture",
    file: "tests/matches/defects/d04-postponement-cross-provider.test.mjs",
    expect: {
      kind: "assertion",
      pattern: /must resolve to one fixture, not a duplicate/,
    },
  },
  {
    id: "D-05",
    audit: "M-16",
    title: "non-Latin team names collapse to one canonical key and abort the batch",
    file: "tests/matches/defects/d05-non-latin-identity.test.mjs",
    expect: {
      kind: "sqlite",
      constraint: "fixtures_distinct_teams_check",
    },
  },
  {
    id: "D-06",
    audit: "M-11",
    title: "missing provider keys still POST an all-failed payload and report ok",
    file: "tests/matches/defects/d06-missing-secret-no-post.test.mjs",
    expect: {
      kind: "assertion",
      pattern: /a run without provider credentials must not reach the ingest endpoint/,
    },
  },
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
    id: "D-09",
    audit: "M-30",
    title: "partially failed multi-league competition is reported as succeeded",
    // Coverage note (R-03): ingest-only. The sidecar -> ingest -> API path for a
    // multi-league competition is not exercised here yet; see README.
    file: "tests/matches/defects/d09-wcq-partial-status.test.mjs",
    expect: {
      kind: "assertion",
      pattern: /six of seven qualifying leagues failed, so the run is not fully succeeded/,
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
