# Matches fixture identity — proposal (Phase 1A-2b)

Status: **proposal only. No schema change and no migration is implemented.**

Audit reference: [`matches-audit.md`](./matches-audit.md) M-21, M-22, M-23, M-35.

## What Phase 1A-2b changed without a schema change

`lib/matches/reconcile.ts` now treats kickoff proximity as a **candidate
window**, never as proof:

| Evidence | Role |
| --- | --- |
| provider fixture ID (`api_football_fixture_id`, `football_data_match_id`) | primary identity. A hit on the same provider ID always updates that row. |
| competition + confirmed home/away `team_id` | required. An unresolved team (provider-scoped duplicate) never forces a merge. |
| derived season (`fixtureSeasonKey`: 1 July for clubs, calendar year for national teams) | required. There is no `season` column, so this is inferred from the kickoff. |
| normalised round (`roundIdentity`/`roundsAreCompatible`) | required and compatible through a **controlled stage map**. `Matchday 5`, `Regular Season - 5` and `REGULAR_SEASON - 5` compare equal; Final, Semi-final, Quarter-final, Round of 16/32 and named groups are distinct. League and group rounds need a round number; a group round also needs an explicit group letter. `Matchday`, `Group A` without a number and a generic `Group Stage` never merge. Final / Semi-final / Round of 16 may merge without a number. Generic `Play-off`, `Qualification`, `Preliminary` and `Knockout` stages require a number on both sides. A missing or unrecognised stage never merges. |
| kickoff distance | ≤36h is only the search window; ≤14 days is allowed **only** with `postponed`/`suspended` evidence on either side. |
| candidate count | the merge is applied only to a **one-to-one** pairing: the incoming fixture names exactly one candidate and no other fixture in the batch claims that candidate. One-to-many, many-to-one and many-to-many sets stay separate, in any input order. |
| same-batch updates | a stored row updated by an exact provider-ID hit in the same batch is re-checked with its **updated** identity. If the new round or kickoff conflicts with the cross-provider candidate, the old snapshot alone does not bind it. |
| `fixtures.provider_updated_at` | kickoff/status/round authority. Only an applied schedule update advances it, so an older run cannot revert a confirmed reschedule. |

Kickoff authority is unchanged: API-Football wins when it reports the
competition successfully in the run, football-data may apply the schedule only
when the run has no successful API-Football result for that competition, and a
fixture whose primary provider is football-data keeps it.

The bound on this approach: `provider_updated_at` records the **run** time, not
a provider-reported update time, and the season is inferred. Both are
conservative but not exact.

`last_synced_at` and `updated_at` are written from the run's `completedAt`, so
they are guarded with a monotonic comparison: replaying a stale batch after a
newer run no longer moves them backwards (Phase 1A-4, covered by
`tests/matches/behavior/fixture-timestamps-monotonic.test.mjs`). The remaining
sync-observability gap — a **per-competition** last success — is tracked with
D-08 and is now implemented by migration `0003` in
[`matches-per-competition-sync-proposal.md`](./matches-per-competition-sync-proposal.md).

## Gaps the current schema cannot express

1. **No explicit season.** `fixtures` has no `season`/`matchday` column. The
   derived 1 July boundary can mis-classify a rescheduled match that crosses the
   boundary, and national-team competitions with a multi-year cycle are only
   approximated by the calendar year.
2. **No provider update timestamp.** `provider_updated_at` is set to the run's
   `completedAt`. It can order two ingest runs, but it cannot distinguish "the
   provider has not changed anything" from "the provider changed and we did not
   see it". A true out-of-order guard needs the provider's own `updated_at`.
3. **No provider identity table.** Fixture IDs are two nullable columns on
   `fixtures`. A third provider, or a provider that re-uses an ID, cannot be
   represented without another migration.
4. **No unresolved queue.** M-22/T-05 ask for `dedup_unresolved` when two rows
   are plausible but unproven. Today the rows are simply kept; there is no
   record that they need human review.
5. **No unique pair constraint.** `fixtures` still has no
   `(competition_id, home_team_id, away_team_id, kickoff_at)` unique index, so
   the application check is the only protection (M-35, M-23).

## Proposed schema (not implemented)

```sql
-- One row per (provider, external id). Replaces the two nullable columns and
-- allows more than two providers.
CREATE TABLE fixture_provider_identities (
  fixture_id  TEXT NOT NULL REFERENCES fixtures(fixture_id),
  provider    TEXT NOT NULL CHECK (provider IN ('api_football', 'football_data')),
  provider_fixture_id TEXT NOT NULL,
  provider_kickoff_at TEXT,        -- provider's own reported kickoff
  provider_status     TEXT,
  provider_updated_at TEXT,        -- provider-supplied update time, when available
  first_seen_at TEXT NOT NULL,
  last_seen_at  TEXT NOT NULL,
  PRIMARY KEY (provider, provider_fixture_id)
);

-- Explicit season instead of inferring it from the kickoff date.
ALTER TABLE fixtures ADD COLUMN season_key TEXT;
ALTER TABLE fixtures ADD COLUMN season_phase TEXT; -- e.g. regular, group, knockout

-- Human-review queue for plausible-but-unproven pairs (M-22/T-05).
CREATE TABLE fixture_dedup_unresolved (
  unresolved_id TEXT PRIMARY KEY,
  left_fixture_id  TEXT NOT NULL REFERENCES fixtures(fixture_id),
  right_fixture_id TEXT NOT NULL REFERENCES fixtures(fixture_id),
  reason TEXT NOT NULL,            -- e.g. ambiguous_candidates, season_mismatch
  created_at TEXT NOT NULL,
  resolved_at TEXT,
  resolution TEXT
);
```

Rules that the proposal would make explicit:

* identity = provider identity row, or (competition, confirmed home/away,
  season key, compatible round) with exactly one candidate;
* kickoff = the primary provider's identity row, or the most recent applied
  provider update when the primary provider has no coverage;
* any row with more than one candidate, or a season/round conflict, goes to
  `fixture_dedup_unresolved` rather than being merged;
* a team whose identity is provider-scoped (see
  [`matches-team-identity-proposal.md`](./matches-team-identity-proposal.md))
  cannot be used as the sole basis for a fixture merge.

A real migration would also need `(competition_id, season_key,
home_team_id, away_team_id, round)` as a candidate index, plus a backfill that
reads the existing two nullable provider columns into
`fixture_provider_identities`.

## Deliberate limits in Phase 1A-2b

* Round evidence that both providers omit is not merged automatically.
* A reschedule that also changes the round and moves outside 36h is not merged
  unless one side is `postponed`/`suspended`.
* When a run contains two plausible candidates, a third row is kept; no
  "nearest kickoff" tie-break is applied.
* Everything runs against the `node:sqlite` D1 shim; real D1, workerd/Wrangler,
  provider payload drift and rate limits are still untested.
