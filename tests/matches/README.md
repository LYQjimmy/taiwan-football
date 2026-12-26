# Matches offline tests and acceptance evidence

Phase 1A-1 test foundation for the matches pipeline, extended in Phase 1A-2
when D-02 and D-05 were fixed, in Phase 1A-2b when D-03 and D-04 were fixed,
in Phase 1A-3 when D-01, D-06 and D-09 were fixed, in Phase 1A-4 when
D-07 was fixed, in Phase 1A-4b when D-08 was fixed, and in Phase 1A-5 when
D-10 was fixed. Phase 1A-6b-2 added the acceptance suite; Phase 1A-6c
added payload digest, catalog cache, drift detection, run diagnostics, the
read-only quota dashboard, alert rules and the reservation retention strategy.

Three runtimes are used, and they prove different things:

| Layer | Engine | Proof | Not proof |
| --- | --- | --- | --- |
| `behavior/*.test.mjs` | `node:sqlite` D1 shim through `__SITES_D1_TEST_DATABASE__` | product logic, SQL guards, route contracts, quota arithmetic | workerd/D1 transaction, batch-atomicity or trigger semantics |
| `acceptance/*.test.mjs` | real Miniflare/workerd D1 binding | real D1 batch/transaction, constraint and trigger behaviour on the shipped migration files | the deployed compatibility date and the Cloudflare production account |
| production Cloudflare D1 | deployed engine + account | nothing until a staging/authorized run | — |

Everything here is offline: Vite's SSR module runner loads the real TypeScript
modules and `fetch` is replaced with an in-process router. The acceptance suite
starts a local Miniflare instance, so no provider, Sites, Cloudflare or remote
database request ever leaves the machine. Production Cloudflare acceptance is
**not** covered by any test in this directory; see the runbook and the
deployment checklist in the design document.

Audit reference: [`docs/phase0/matches-audit.md`](../../docs/phase0/matches-audit.md).
Operations reference: [`docs/phase0/matches-quota-runbook.md`](../../docs/phase0/matches-quota-runbook.md).

## Layout

| Path | Purpose |
| --- | --- |
| `support/harness.mjs` | Vite module loader, D1 shim, migrations, `fetch` mock, payload builders. |
| `support/miniflare-d1.mjs` | Real Miniflare/workerd D1 runtime + migrations for the acceptance suite. |
| `support/server-only-stub.mjs` | Alias for Next.js' `server-only` marker so worker modules load in plain Node. |
| `behavior/*.test.mjs` | Green tests. These describe behaviour the product already has and run in CI. |
| `acceptance/*.test.mjs` | Green tests on a real Miniflare D1 runtime. Also part of `scripts/check-local.mjs`. |
| `defects/*.test.mjs` | Known defects that are still open. Each file asserts the **correct** behaviour, so it is expected to be **red**. |
| `tools/*.test.mjs` | Tests for the reproduction tooling itself (green, runs in CI). |

## Fixed defects

D-02 (M-15/M-21), D-03 (M-22), D-04 (M-21/M-22), D-05 (M-16),
D-01 (M-27), D-06 (M-11), D-07 (M-33), D-08 (M-19), D-09 (M-30) and
D-10 (M-04) are fixed. Their cases moved to `behavior/` and now run in CI:

* `behavior/public-error-caching.test.mjs` — an outage is never cached
  (D-07/M-33): a 503 from `/api/matches` is `no-store` and carries no
  `max-age` / `s-maxage` / `stale-while-revalidate` in the route response or the
  final Worker response. The competition page stays `no-store` both when data
  is unavailable and when it renders, the 400 stays `no-store`, and a
  successful API response keeps `public, max-age=300, s-maxage=900,
  stale-while-revalidate=3600` with no `no-store`.
* `behavior/fixture-timestamps-monotonic.test.mjs` — `fixtures.last_synced_at`
  and `fixtures.updated_at` only move forward (D-08 timestamp half): a newer
  run advances them, replaying an older batch cannot lower them, a first
  (older) batch still records its own time, and a stale batch cannot revert a
  newer round or kickoff either.
* `behavior/per-competition-last-synced.test.mjs` — the public
  `last_synced_at` belongs to the requested competition (D-08): a partial
  success, another competition's success and a never-synced competition cannot
  move or borrow it, legitimate empty data counts as a full success, and an
  older replay cannot lower it.
* `behavior/per-competition-sync-state.test.mjs` — `competition_sync_state`
  semantics (D-08): attempt, data and success timestamps compared
  independently; a newer failure/partial does not block a later-arriving older
  full success; reverse order and equal timestamps never flip the attempt or
  regress a field; partial success advances data but not the full success time;
  replays are idempotent; a single failed batch rolls back fixtures and state,
  and a failure in the second 75-statement chunk leaves the first chunk
  committed while a replay recovers; the state statement is committed after
  the data statements.
* `behavior/migration-competition-sync-state.test.mjs` — additive migration
  `0003`: a fresh database and an existing 0000–0002 database both get the
  table with the expected columns, CHECK and FK, existing rows survive
  unchanged, and no history is backfilled.
* `behavior/sync-state-page.test.mjs` — the competition page shows
  `完整同步` and `資料更新` separately, a never-synced competition says
  `尚未同步`, a full success with no fixtures is not "never synced", and the
  internal attempt status / error summary never appears in the HTML.
* `behavior/competition-timestamp-format.test.mjs` — `competitions.updated_at`
  compares mixed timestamp formats safely (R-01): a seeded SQLite
  `CURRENT_TIMESTAMP` value (`YYYY-MM-DD HH:MM:SS`) and an ingest ISO 8601
  value (`YYYY-MM-DDTHH:MM:SS.sssZ`) are normalised before comparison, so an
  earlier ISO time cannot beat a later SQLite time on the same day, an older
  batch cannot lower a newer value, a newer batch still advances it, and the
  same instant in a different format keeps its stored representation.

* `behavior/provider-application-errors.test.mjs` — API-Football's HTTP 200
  `errors` payload is classified instead of being treated as success (D-01):
  authentication, quota, permission, competition-not-found and unknown errors
  are distinct. A legitimate `errors: []` / `response: []` stays successful
  empty data, and one failed league does not mark the rest as failed. `/leagues`
  and `/fixtures` share one decision order (HTTP status, then body, then
  application errors), so a non-empty `errors` value of any shape — a bare
  number, `[null]`, `[{}]`, a non-string value — is a failure, and an explicit
  `errors` object is still classified when the normal `response` array is
  missing.
* `behavior/sidecar-credentials.test.mjs` — a run without any usable provider
  key makes no provider or ingest request and reports `ok: false` (D-06).
  One missing provider still keeps the other source and posts its fixtures. The
  same preflight rejects a missing/blank `MATCHES_SIDECAR_TOKEN` or a
  non-HTTPS/malformed `SITES_INTERNAL_BASE_URL` before the first provider
  request, returning `missing_internal_secret` or `invalid_internal_url`.
* `behavior/wcq-partial-end-to-end.test.mjs` — World Cup qualifying fans out
  into seven league requests; one success plus six failures is `partial`, not
  `succeeded` (D-09). The successful fixture survives into `fixtures`, the six
  failure reasons reach `fixture_sync_runs.error_summary`, and `/api/matches`
  serves the stored fixture while never exposing that internal summary.
  All-succeeded (including legitimate empty data) and all-failed runs are
  covered too. The case pins the clock and the season dates, so it no longer
  depends on the year the suite runs in.
* `behavior/multi-season-requests.test.mjs` — every API-Football season whose
  dates overlap the 42-day window is requested, not just the current or latest
  one (D-10/M-04). Exact boundary dates are inclusive, a window inside one
  season still makes one request, and seasons that do not overlap are never
  requested. Duplicate catalog years and league IDs shared by two competitions
  collapse into one **request-plan** entry; each referencing competition still
  receives its own payload result. That is not multi-attribution: ingest looks
  fixtures up by provider fixture ID, so the same API-Football fixture ID maps
  to a single `fixtures` row and keeps its existing `competition_id` (the
  update never rewrites it). The schema has no fixture ↔ competition link
  table, so cross-competition rows and multiple attribution are not guaranteed.
  A legal empty response from all seasons is a full success, a fixture returned
  by two overlapping seasons is stored once, and one failed season makes the
  competition `partial` with no full-success time while the other season's
  fixtures still reach `/api/matches`. The suite also covers a 51-result
  two-season payload (38 API-Football + 13 football-data), distinct fixtures
  from each season, and every required season failing.
* `behavior/team-identity-shortname.test.mjs` — full name beats short name,
  Unicode/umlauts/affixes normalise, provider IDs and Chinese translations are
  preserved, replay is idempotent.
* `behavior/team-identity-non-latin.test.mjs` — CJK, Greek, Cyrillic and
  accent-only names produce distinct non-empty keys, and fixtures store two
  teams.
* `behavior/team-identity-edge-cases.test.mjs` — same name with different
  provider IDs, youth/reserve/women's sides, Latin vs CJK names, and provider
  IDs as the identity anchor.
* `behavior/team-identity-ambiguity.test.mjs` — a cross-provider name with
  several same-name teams is stored separately instead of being bound
  arbitrarily (R-01); scoped duplicates never inherit another team's verified
  Chinese name (R-02); known single-candidate mappings and replays still hold.
* `behavior/fixture-identity-rounds.test.mjs` — kickoff proximity is only a
  candidate window (D-03): different rounds, different stages and a season
  boundary all stay separate, and an unresolved team identity never forces a
  fixture merge. Round compatibility uses a controlled stage map, so Final,
  Semi-final and Quarter-final never conflate. League and group rounds need a
  round number (and a group letter), generic play-off, qualification,
  preliminary and knockout stages also need a number, while Final, Semi-final
  and Round of 16 may merge without one.
* `behavior/fixture-identity-postponement.test.mjs` — fixture identity and
  kickoff authority are separate (D-04): a match postponed beyond 36h still
  merges when season/round evidence agrees, the primary provider keeps kickoff
  authority, provider arrival order does not matter, an older run cannot revert
  a confirmed reschedule, and several candidates are ambiguous.
* `behavior/fixture-identity-batch-ambiguity.test.mjs` — a batch is checked in
  both directions before binding (R-02): one-to-many, many-to-one and
  many-to-many candidate sets stay separate regardless of input order, while
  unambiguous one-to-one pairs still merge and replays stay idempotent. A
  stored row that is updated by an exact provider-ID hit in the same batch is
  re-checked with its updated round and kickoff, so a stale snapshot alone
  cannot bind a conflicting candidate.

The known-defect list is now **empty**: D-01 through D-10 are fixed and their
cases live in `behavior/`. `npm run test:matches:defects` reports
`Known-defect list is empty: 0 open cases` and never claims a reproduction. The
D-08 schema change is implemented as the additive migration
[`drizzle/0003_competition_sync_state.sql`](../../drizzle/0003_competition_sync_state.sql);
remote migration still requires explicit human authorization.

The remaining fixture-identity limits (no explicit season column, no
provider-supplied update time, no unresolved queue) and the proposed schema are
documented in
[`docs/phase0/matches-fixture-identity-proposal.md`](../../docs/phase0/matches-fixture-identity-proposal.md).
No migration is implemented here.

The remaining cross-provider ambiguity (same display name, no shared provider
ID, no country evidence) is documented together with the proposed
`team_provider_identities` / `teams.country_code` schema and the existing
duplicate repair plan in
[`docs/phase0/matches-team-identity-proposal.md`](../../docs/phase0/matches-team-identity-proposal.md).
No migration is implemented here.

## Running

```sh
npm run test:matches:behavior   # green expectations, also part of scripts/check-local.mjs
npm run test:matches:acceptance # real Miniflare D1 acceptance, also part of check-local
npm run test:matches:tooling    # classifier unit tests, also part of scripts/check-local.mjs
npm run test:matches:defects    # red expectations; currently an explicit empty list
```

With no open defects the reproduction runner exits 0 only after printing that
the list is empty. `node scripts/check-matches-defects.mjs --list` does the same.
When a new defect is found, add its case to
`scripts/lib/matches-defect-cases.mjs` and its file to `tests/matches/defects/`;
a single case can then be run with `node --test <file>` or
`node scripts/check-matches-defects.mjs D-XX`.

## Real Miniflare D1 acceptance

`behavior/*` runs on the `node:sqlite` shim. That proves the logic, not the
engine. `acceptance/miniflare-d1-acceptance.test.mjs` starts a real Miniflare
instance, binds a real D1 database, applies the real `drizzle/0000`–`0005`
files, and runs the real sidecar bundle, Claim route, Ingest route and public
read against it. It covers:

| Case | What it proves on workerd D1 |
| --- | --- |
| A1 | Normal governed sync commits fixtures, run, sync state and both settlements. |
| A2 | A 00:00 UTC crossing stops before the next fixture and settles on the old day. |
| A3 | Exact replay is idempotent; a changed payload under the same run id is `run_conflict`. |
| A4 | An expired lease aborts the guarded tail; run/state/settlement roll back together. |
| A5 | Fixtures committed in an earlier chunk survive a failed tail; the page shows them with no `lastSyncedAt`. |
| A6 | A later successful run heals the competition without duplicating fixtures. |
| A7 | After a prior success, a partial failure leaves newer fixture rows under the old `lastSyncedAt`. |
| A8 | Counter-example: a normal partial sync commits the tail, so `MAX(fixtures.last_synced_at) = last_data_received_at` and the partial-write drift query stays empty; only the legacy `last_succeeded_at` rule would flag it. |
| A9 | A larger governed payload racing a smaller one on the same `runId` conflicts (`run_conflict`, 409) before any fixture chunk, run, state or ledger change. |
| A10 | The same quota envelope with a different business payload on the same `runId` is a conflict, never a false replay. |
| A11 | A historical `payload_digest IS NULL` row is never a replay and is never backfilled. |
| A12 | A partial governed run keeps a run-id/digest binding after a failed tail; a different payload is `run_conflict`, the same digest resumes and completes. |
| A13 | A governed football-data-only tail failure rolls back the run row and all sync state together; the failed tail is not a replay and the same digest retries safely. |
| A14 | Repeated same-digest retry failure before the first batch keeps the partial binding; another digest is `run_conflict` and the same digest completes. |
| A15 | A committed batch whose acknowledgement is lost keeps the partial binding on real D1; another digest is refused and the same digest completes. |

The failure injection replaces one statement inside a real D1 batch with invalid
SQL, so the rollback is workerd's own, not the harness's. Tests assert
`meta.served_by === "miniflare.db"` to prove the engine identity.

Two caveats:

* The bundled workerd supports compatibility date `2026-05-22`, while the
  deployment config uses a newer date. D1 prepare/batch/exec, constraint and
  trigger semantics are the same, but this is not the deployed engine version.
* The acceptance suite is offline evidence only. It does not call a provider,
  settle production quota, or prove production deployment readiness. A real
  Cloudflare D1 run on an authorized staging account, with the deployed
  compatibility date and remote migrations applied, is a separate step and is
  not automated here.

A4 also asserts the run summary: an expired lease must surface as
`status: "failed"`, `reason: "lease_lost"`, `sitesStatus: 409`, never as
`succeeded` (D-A). A5 asserts `status: "failed"`, `reason: "ingest_failed"`,
`sitesStatus: 500`. The D-A regression cases in `quota-pipeline.test.mjs`
cover `lease_lost`, `run_conflict`, an HTTP 503, a network error, and the
football-data-only path. A5 and A8 together separate the two similar-looking
states: an Ingest refusal means the guarded tail did not commit, but fixture
chunks before the tail may already have; a normal `partial` run commits the tail
and keeps `MAX(fixtures.last_synced_at)` equal to `last_data_received_at`.

Partial-write identification, timestamp semantics, recovery and abnormal
reservation handling are documented in
[`docs/phase0/matches-quota-runbook.md`](../../docs/phase0/matches-quota-runbook.md).

The Q-01–Q-74 matrix assertion in `quota-ledger.test.mjs` now requires every
case to have a titled test: ledger cases in that file, the declared integration
cases in `quota-pipeline.test.mjs`. A silently missing case fails the matrix.

## Phase 1A-6c coverage

All cases below are green offline tests using the `node:sqlite` shim, the
mock provider router and injected clocks. They are not production acceptance.

* `behavior/migration-payload-digest.test.mjs` — official migration `0007` is
  registered in the Drizzle journal after `0006` with a matching snapshot
  chain and a single additive nullable column; fresh `0000`–`0007` databases
  and a populated `0006` database upgraded to `0007` preserve news, matches,
  ledger rows, the settlement trigger and historical rows, with historical
  `payload_digest = NULL` never backfilled; the historical `0000`–`0005`
  baseline also upgrades through `0006` and `0007`; re-running `0007` is
  refused without changing the table.
* `behavior/payload-digest.test.mjs` — P0-01–P0-07: Ingest computes a full
  canonical payload digest covering every business field, persists it on the
  run row, replays exactly, rejects changed payloads / `run_conflict` and
  `NULL` history without backfill, tolerates concurrent commits, and covers
  both API-Football-governed and football-data-only/legacy paths. R1-01–R1-06
  (independent review): a per-run lease in `pipeline_leases` fences parallel
  different payloads on one `runId` before any chunk writes on both governed
  and football-data-only paths, a same-envelope different-business payload is
  a conflict rather than a false replay, historical `payload_digest IS NULL`
  stays a conflict, and canonical result/tag ordering drives the digest,
  actual fixture/team/sync-state writes and `error_summary` truncation
  identically. Every replay exit re-checks the whole-payload digest. R2-01�VR2-03
  (independent review): a partial governed or football-data-only commit keeps
  the run-id/digest binding (expired on controlled failure, or naturally after
  a worker interruption) so another digest is `run_conflict` while the same
  digest can safely resume; stale owners stay fenced out; and a governed
  football-data-only run commits its run row and complete sync state in one
  atomic tail, so a tail failure is never reported as a replay and a legal
  retry converges. R3-01/R3-02: lease finalization derives from durable state
  (whether a committed run row exists), so a same-digest retry that fails
  before its first batch, or commits a batch whose acknowledgement is lost,
  preserves the unfinished run-id/digest binding; repeated failures cannot
  erase it, another digest stays `run_conflict`, stale owners remain fenced,
  and the same digest safely completes. Ungoverned legacy chunking is unchanged.
* `behavior/catalog-cache.test.mjs` — CACHE-01–CACHE-08: valid-until expiry
  (UTC day end), digest tamper and future/cross-day rejection, best-effort
  runtime cache, hit skipping `/leagues` while still running claim, budget,
  lease and settlement guards, lease/request savings, and failures or
  incomplete catalog never masked by cached data.
* `behavior/drift-detection.test.mjs` — DRIFT-01–DRIFT-04: guarded-tail partial
  writes detected from fixtures newer than `last_data_received_at` (or missing
  state), normal partial syncs advance data without drift, the rule never
  compares against `last_succeeded_at`, equal timestamps are not drift, and
  detection is read-only.
* `behavior/run-diagnostics.test.mjs` — DIAG-01–DIAG-02: recorded run statuses
  and safe failure stages/reasons, the D-B evidence-only blind spot
  (`guarded_tail` / `partial_commit`) with or without open reservations,
  read-only bounded queries, malformed summaries tolerated, and no raw
  `error_summary`, provider text, tokens or digests exposed.
* `behavior/quota-dashboard.test.mjs` — DASH-01–DASH-02: conservative
  `used + reserved + external_upper` totals, available quota, purpose splits,
  open/expired reservations and abandoned holds; every query is a SELECT and
  table snapshots are unchanged before/after, including with a live/expired
  lease; secrets are never returned.
* `behavior/alert-rules.test.mjs` — ALERT-01–ALERT-08: runbook §6 thresholds
  (immediate lease/quota failures, 2 consecutive Sites/ingest failures, 3
  consecutive degraded statuses, sustained hold without a live lease, usage
  above 80%, ledger integrity flags, drift beyond interval + grace, public
  `lastSyncedAt` stale for 2 schedules), deduplication of repeated runs/active
  alerts, recovery with a single `resolved` notification, recurrence, and safe
  evidence fields.
* Retention strategy:
  [`docs/phase0/matches-quota-reservation-retention.md`](../../docs/phase0/matches-quota-reservation-retention.md)
  documents the no-deletion retention tiers, leak-record fields and the
  no-automatic-deletion rule for unfinished-run digest bindings; no cleanup,
  refund or release is implemented. The runbook documents the binding
  retention policy, migration `0007` deployment order and rollback limits.

Remaining 1A-6c limits: `drizzle/0007_fixture_sync_run_payload_digest.sql` is an
official additive migration in journal/snapshot order after news `0006`, and
its nullable `payload_digest` column stays `NULL` for ungoverned runs and
historical rows. A historical `payload_digest IS NULL` is never a valid replay
and is never backfilled. Governed runs retain an unfinished run's
`matches-ingest-run:<runId>` lease row as a durable digest binding (expired at
`1970-01-01T00:00:00.000Z` until the run row commits); only the same digest may
take it over, and operators must not delete bindings that have not been safely
resolved. These modules add no table, binding, route, cron or deployment
change; alert rules are a pure state machine and the dashboard/diagnostics/drift
modules are read-only. Merging to `development` is not production readiness or
authorization: production D1 migration (apply `0007` only after official
`0000`–`0006`, before governed runtime code that writes the column), deployment
and any rollback remain unauthorized pending explicit human approval, backup
and verification; dropping the column or deleting retained bindings is not an
allowed rollback shortcut. See the runbook and retention document for the
complete operational limits.

## How a defect counts as reproduced

`scripts/check-matches-defects.mjs` runs one `node --test` process per case and
classifies the outcome with `scripts/lib/matches-defect-classifier.mjs`:

* TAP summary must be exactly `tests=1`, `fail=1`, `pass=0`, `skip=0`,
  `cancelled=0`, `todo=0`.
* The process must exit with the ordinary failing-test code `1`, and must not
  have been terminated by a signal.
* The failure must be `failureType: testCodeFailure` and match the expectation
  declared in `scripts/lib/matches-defect-cases.mjs` — either an
  `ERR_ASSERTION` whose message matches the case's pattern, or an `ERR_SQLITE*`
  error whose message is exactly `CHECK constraint failed: <constraint>`. A
  message alone is not enough, and a superset constraint name does not match.
* Module-load errors, syntax errors, crashed hooks, plain thrown errors,
  node/runner timeouts, spawn failures, crashes without a TAP summary, and
  unexpected passes are reported as failures of the runner, never as
  `REPRODUCED`.

The classifier has its own positive/negative unit tests in
`tools/defect-classifier.test.mjs`; they run in CI.

## Known coverage gaps

* **Cross-script identity is not transliterated.** A club reported as both
  "Japan" and "日本" is only one team when the provider ID (or a controlled
  alias) links the rows; name normalisation alone never merges scripts.
* **Same name across providers is not scoped by country.** A cross-provider
  name-only match merges only when exactly one same-name team is known. If
  several same-name teams exist, the incoming team is stored separately rather
  than guessing. The remaining merge/repair work needs a country scope and an
  explicit provider identity map; see the proposal document above. A
  provider-scoped duplicate also never inherits the base team's verified
  Chinese translation.
* **Latin accents are folded, other scripts' marks are not.** `München` and
  `Munchen` agree, but Japanese voiced sound marks (が ≠ か), Greek
  tonos/diaeresis and Arabic harakat are preserved because they change the
  name.
* **Fixture identity has no explicit season or provider update time.** Season
  is derived from the kickoff (1 July boundary for clubs), and
  `provider_updated_at` records the ingest run, not a provider-supplied
  timestamp. A round/season conflict or an ambiguous candidate set keeps the
  rows separate but is not queued for review; see
  [`docs/phase0/matches-fixture-identity-proposal.md`](../../docs/phase0/matches-fixture-identity-proposal.md).
* **The public sync time is per competition.** `competition_sync_state`
  (migration `0003`) records the last full success and the last data received
  for each competition, so another competition's success can no longer label
  stale data. A never-synced competition reports `null` and is labelled
  `尚未同步`; historical run data is deliberately not backfilled. Remote
  migration and deployment still require explicit human authorization.
* **A partial-only batch advances `last_data_received_at`, not
  `last_synced_at`.** A `partial` run stores its successful fixtures and
  failure reasons, and the page shows the last data time separately from the
  last full success. A competition that never fully succeeds keeps its previous
  full-success time (or `null`).
* **The internal error summary is never public.** `fixture_sync_runs.error_summary`
  is read by operators only; `/api/matches` exposes fixtures and availability,
  not the provider/competition error strings.
* **D-09 is now covered end to end.** The World Cup qualifying case exercises
  the sidecar fan-out, ingest status derivation and `/api/matches`. The schema
  still has only `competitions_succeeded` and `competitions_failed`, so
  `competitions_failed` counts every competition that did not fully succeed
  (partial + failed); the partial count is returned by `ingestMatchSync` and
  the run status is `partial`.
* **The provider request interval is injectable only for tests.** The scheduled
  worker always uses the production 7 s gap. `runScheduledMatchSync` accepts an
  optional third argument so the offline end-to-end case can fan out to seven
  mocked leagues without waiting; no production caller passes it.
* **Multi-season overlap multiplies provider requests.** Before D-10 a round
  issued 1 `/leagues` + 19 `/fixtures` = 20 API-Football requests. Requesting
  every overlapping season adds one request per additional season per league
  ID: with two overlapping seasons everywhere it is 1 + 38 = 39 per round,
  i.e. 156/day if all four rounds hit that shape. 156 is a **double-season
  assumption, not an absolute cap**: the planner has no hard season-count
  limit, so more overlapping catalog years would add more requests. Counting
  the 6 football-data calls and the ingest POST, Worker subrequests are 27
  (single season) / 46 (double); pacing is 126 s / 259 s (18 / 37 gaps of
  7 s). The planner de-duplicates identical league/season pairs but has no
  daily ledger, remaining-quota check or budget-refusal behaviour; full quota
  governance remains Phase 1A-6.
* **The payload result cap is bounded, not 50.** `parseMatchSyncPayload`
  accepts up to `MAX_MATCH_SYNC_RESULTS = 200` results; the previous 50-result
  cap rejected the legal two-season shape of 38 API-Football + 13
  football-data = 51 results with HTTP 400. Each result still allows at most
  1,500 fixtures and the ingest route still enforces its 2 MB body limit.
* The D1 shim is not real D1: it covers the SQL used by ingest, not network
  errors, throttling or a real remote migration.
* No workerd/Wrangler coverage: `cron`, Cloudflare bindings and `wrangler dev`
  are not exercised.
* Page coverage is limited to response headers and the unavailable/empty marker:
  `behavior/public-error-caching.test.mjs` renders `/matches/:slug`, but empty
  states and M-41 provider attribution are still untested.
* Provider payloads are fixtures; real API field drift and rate limiting are
  out of scope.

## Conventions

* Assert observable behaviour (HTTP status, headers, stored rows, payload
  results) rather than source text.
* Never weaken an assertion, never `skip`, and never add a fake timer or mock
  just to turn a red defect green.
* When a defect is fixed, move its file from `defects/` to `behavior/`, keep the
  assertion, add it to the `matches-behavior-tests` step in
  `scripts/check-local.mjs`, and remove the entry from
  `scripts/lib/matches-defect-cases.mjs`.
* The D1 shim mirrors D1 closely enough for ingest paths (foreign keys on,
  atomic batches, `prepare/bind/all/first/run/batch/exec`). It is not a
  substitute for a real D1 run.
