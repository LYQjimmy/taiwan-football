# Matches per-competition sync state — implemented (Phase 1A-4b)

Status: **implemented as additive migration `0003_competition_sync_state.sql`.
No remote migration was executed and existing rows were not backfilled.**

Audit reference: [`matches-audit.md`](./matches-audit.md) M-19 (defect D-08).

## The problem

The public page and `/api/matches` label a competition with `last_synced_at`,
but the value is derived from the most recent **run-wide** success:

```sql
SELECT completed_at
FROM fixture_sync_runs
WHERE competitions_succeeded > 0
ORDER BY completed_at DESC
LIMIT 1
```

`fixture_sync_runs` has no competition column, so the value answers "when did
anything last sync", not "when did *this* competition last sync". A LaLiga page
can therefore display a timestamp from a Premier League run that happened
minutes ago while the LaLiga data is days old, and a partial or fully failed
LaLiga run cannot be told apart from a successful one.

## Why the existing tables cannot express it

| Candidate | Why it is not equivalent |
| --- | --- |
| `fixture_sync_runs.completed_at` | Run-wide. No competition mapping; a success for one competition advances it for every competition. |
| `fixture_sync_runs.competitions_succeeded` | Only a count over the whole run. A run where one other competition succeeded still counts. |
| `fixtures.last_synced_at` | Per fixture. Legitimate empty data (`errors: []`, `response: []`) produces no row, so a successful empty sync would never advance anything. A partial success still stores the successful fixtures, so a partially failed competition would advance. |
| `competitions.updated_at` | Catalogue metadata (`NOT NULL DEFAULT CURRENT_TIMESTAMP`), written on every ingest upsert and seeded by migration `0002`. A never-synced competition looks synced at migration time. |

There is also no place to record the **attempt** itself (failed or partial), so
operators and the public page cannot distinguish "never synced", "last attempt
failed" and "synced stale".

## Implemented schema (migration 0003)

One additive table, no change to existing columns and no backfill:

```sql
CREATE TABLE `competition_sync_state` (
  `competition_id` text PRIMARY KEY NOT NULL,
  `last_attempted_at` text,
  `last_succeeded_at` text,
  `last_data_received_at` text,
  `last_attempt_status` text,
  `last_error_summary` text,
  `updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  CONSTRAINT "competition_sync_state_status_check"
    CHECK ("last_attempt_status" IN ('succeeded','partial','failed')),
  FOREIGN KEY (`competition_id`) REFERENCES `competitions`(`competition_id`)
);
```

Drizzle equivalent in `db/schema.ts`:

```ts
export const competitionSyncState = sqliteTable(
  "competition_sync_state",
  {
    competitionId: text("competition_id")
      .primaryKey()
      .references(() => competitions.competitionId),
    lastAttemptedAt: text("last_attempted_at"),
    lastSucceededAt: text("last_succeeded_at"),
    lastDataReceivedAt: text("last_data_received_at"),
    lastAttemptStatus: text("last_attempt_status"),
    lastErrorSummary: text("last_error_summary"),
    updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    check(
      "competition_sync_state_status_check",
      sql`${table.lastAttemptStatus} IN ('succeeded','partial','failed')`,
    ),
  ],
);
```

All observation columns are nullable on purpose: `NULL` means "no such event
has ever been recorded". Nullable columns avoid the `competitions.updated_at`
mistake where a `DEFAULT CURRENT_TIMESTAMP` makes a never-synced row look
synced.

### Semantics

| Column | Written when | Never written when |
| --- | --- | --- |
| `last_attempted_at` | Any supported result exists for the competition in a completed run. | The competition has no supported result in the payload. |
| `last_attempt_status` | Same as above: `succeeded` only when **every** supported result for that competition succeeded (`errors: []` and an empty `response` still counts), `partial` when some succeeded, `failed` when none did. | Never-synced competitions keep `NULL`. |
| `last_succeeded_at` | Only on `succeeded`. Includes a legitimate empty result, because success is about the response, not the row count. | Partial, failed, provider errors, quota, auth, timeouts. |
| `last_data_received_at` | On a full or partial success, i.e. at least one supported result produced a valid (possibly empty) response. | Failed-only runs, provider errors, quota, auth, timeouts. A newer failure leaves the previous data time intact. |
| `last_error_summary` | Internal reasons for `partial` / `failed`, same shape as `fixture_sync_runs.error_summary`. | `succeeded`. |

Write rules (implemented as one atomic `INSERT ... ON CONFLICT DO UPDATE`):

* Each timestamp is monotonic against **its own** previous value:
  `last_attempted_at` against the previous attempt, `last_succeeded_at`
  against the previous success and `last_data_received_at` against the previous
  data observation. A valid full success that completed earlier than the latest
  attempt but arrives later may fill the success time without replacing the
  newer attempt status or error summary.
* A newer attempt always updates `last_attempted_at`, `last_attempt_status`,
  `last_error_summary` and `updated_at`.
* `last_succeeded_at` advances when the incoming full success is newer than the
  previous success (including filling a `NULL`). An older or equal success
  cannot lower or replace an existing value.
* `last_data_received_at` advances when the incoming full or partial success is
  newer than the previous data time (including filling a `NULL`). A failed-only
  batch never touches it.
* At equal timestamps the stored attempt status/error summary are kept, while a
  `NULL` success/data field may still be filled because it is a real
  observation at that instant. A non-`NULL` field never changes at an equal
  timestamp.
* Comparisons use `julianday()` so SQLite `CURRENT_TIMESTAMP` and ISO 8601
  strings are normalised (R-01).
* The state statement is appended after every fixture and run statement, so a
  state row is never committed before the data it describes. `runBatches`
  sends statements in chunks of 75 in order, and the state statements trail the
  data statements, so a failed chunk before them prevents the state update.
* Ingest is intentionally **not** one global transaction: an earlier chunk can
  commit while a later chunk rolls back. The R-02 test injects a failure in the
  second chunk, verifies the first chunk stays committed and the state stays
  absent, then replays the batch and checks that both fixtures and state recover.
  This is a rollback/replay guarantee, not a claim of global atomicity.

This matches the D-08 rules in
`tests/matches/behavior/per-competition-last-synced.test.mjs` and the extended
cases in `tests/matches/behavior/per-competition-sync-state.test.mjs`.

### Read path

`lib/matches/public.server.ts` uses a `LEFT JOIN` on `competition_sync_state`
and returns `last_succeeded_at` as `last_synced_at`, plus
`last_data_received_at` as `last_data_received_at`. `last_attempt_status` and
`last_error_summary` stay internal, like `fixture_sync_runs.error_summary`
today; the API response never serializes them.

The page keeps its `unavailable` state for a database outage. A competition
with `last_succeeded_at IS NULL` renders "完整同步：尚未同步" and the empty
state explains that the first full sync has not completed, rather than
borrowing another competition's timestamp or the migration time. The page shows
`完整同步` and `資料更新` as separate labels so a partial run cannot make a
stale full success look fresh.

### Migration and backfill

* One additive migration: `CREATE TABLE` plus its check constraint. No change
  to `competitions`, `fixtures` or `fixture_sync_runs`; no applied migration is
  rewritten.
* **No backfill.** The existing `fixture_sync_runs` rows cannot be attributed
  to individual competitions (World Cup qualifying fans out into seven league
  results), so any backfill would be invented data. Existing competitions keep
  `NULL` until their next full success and are labelled "尚未同步" until then.
  This is intentionally conservative: no fabricated timestamps.
* Rollout order: apply the migration (local first, remote only with explicit
  human authorization), then deploy ingest and read paths together. Phase 1A-4b
  already deleted the D-08 entry from `scripts/lib/matches-defect-cases.mjs`
  and moved the regression to `tests/matches/behavior/per-competition-last-synced.test.mjs`;
  the code queries `competition_sync_state` directly, so the migration must be
  applied before the updated read path is deployed; if the table is missing the
  read fails into the existing `unavailable` state rather than borrowing a
  timestamp.

### Rejected alternatives

* **Add `last_synced_at` to `competitions`.** It keeps catalogue metadata and
  sync state in one row, but the table already has `updated_at` defaults that
  caused the current confusion; a separate table makes the ownership explicit
  and keeps the migration additive.
* **Add a `competition_id` column to `fixture_sync_runs`.** One run can cover
  several competitions (World Cup qualifying has seven league results) and one
  competition can span providers, so a single run row could not represent a
  per-competition outcome without duplicating the run.
* **Derive from `fixtures.last_synced_at`.** Breaks on legitimate empty data
  and advances on partial success.

## What Phase 1A-4 fixed without a schema change

The timestamp half of D-08 is independent of the table and was fixed in
Phase 1A-4:

* `fixtures.last_synced_at` and `fixtures.updated_at` now only move forward.
  Replaying an older batch after a newer run no longer lowers them.
* `competitions.updated_at` uses a monotonic `CASE` so an older batch cannot
  move the catalogue timestamp backwards either.

These are covered by
`tests/matches/behavior/fixture-timestamps-monotonic.test.mjs`.

## Verification

* `tests/matches/behavior/per-competition-last-synced.test.mjs` — the original
  D-08 regression (per-competition success, partial, empty data, never synced,
  replay).
* `tests/matches/behavior/per-competition-sync-state.test.mjs` — attempt,
  data and success fields compared independently (newer failure/partial →
  older full success, reverse order, equal timestamps); cross-competition
  isolation; replay; single-batch rollback and a failure in the second
  75-statement chunk with replay recovery; statement ordering.
* `tests/matches/behavior/migration-competition-sync-state.test.mjs` — fresh
  database and 0000–0002 upgrade, table shape, CHECK, FK, no backfill.
* `tests/matches/behavior/sync-state-page.test.mjs` — page labels, never-synced
  copy, internal fields absent from HTML.

No remote migration was executed in this phase. D-10 (M-04) is fixed in
Phase 1A-5, outside this proposal's scope; its regression lives in
`tests/matches/behavior/multi-season-requests.test.mjs`.
