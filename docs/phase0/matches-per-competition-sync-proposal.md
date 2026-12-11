# Matches per-competition sync state — proposal (Phase 1A-4)

Status: **proposal only. No schema change and no migration is implemented.**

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

## Minimal schema proposal

One additive table, no change to existing columns and no backfill:

```sql
CREATE TABLE `competition_sync_state` (
  `competition_id` text PRIMARY KEY NOT NULL,
  `last_attempted_at` text,
  `last_succeeded_at` text,
  `last_attempt_status` text,
  `last_error_summary` text,
  `updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  CONSTRAINT "competition_sync_state_status_check"
    CHECK ("last_attempt_status" IN ('succeeded','partial','failed')),
  FOREIGN KEY (`competition_id`) REFERENCES `competitions`(`competition_id`)
);
```

Drizzle equivalent (for the record, not added):

```ts
export const competitionSyncState = sqliteTable(
  "competition_sync_state",
  {
    competitionId: text("competition_id").primaryKey(),
    lastAttemptedAt: text("last_attempted_at"),
    lastSucceededAt: text("last_succeeded_at"),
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

Both timestamp columns are nullable on purpose: `NULL` means "no such event
has ever been recorded". Nullable columns avoid the `competitions.updated_at`
mistake where a `DEFAULT CURRENT_TIMESTAMP` makes a never-synced row look
synced.

### Semantics

| Column | Written when | Never written when |
| --- | --- | --- |
| `last_attempted_at` | Any supported result exists for the competition in a completed run. | The competition has no supported result in the payload. |
| `last_attempt_status` | Same as above: `succeeded` only when **every** supported result for that competition succeeded (`errors: []` and an empty `response` still counts), `partial` when some succeeded, `failed` when none did. | Never-synced competitions keep `NULL`. |
| `last_succeeded_at` | Only on `succeeded`. Includes a legitimate empty result, because success is about the response, not the row count. | Partial, failed, provider errors, quota, auth, timeouts. |
| `last_error_summary` | Internal reasons for `partial` / `failed`, same shape as `fixture_sync_runs.error_summary`. | `succeeded`. |

Write rules:

* `last_attempted_at = MAX(existing, run.completedAt)` so a replayed older
  batch cannot move it backwards.
* `last_succeeded_at = MAX(existing, run.completedAt)` **and only when the
  competition is `succeeded`**. A failed or partial run never touches it.
* `last_attempt_status` and `last_error_summary` follow the newest attempted
  time, not the newest success, so operators see the latest outcome. A replayed
  older batch must not overwrite a newer attempt or its status.

This matches the D-08 rules already encoded in
`tests/matches/defects/d08-last-synced-per-competition.test.mjs`, which then
moves to `tests/matches/behavior/` unchanged.

### Read path

`lib/matches/public.server.ts` becomes a `LEFT JOIN` (or a second PK lookup)
on `competition_sync_state` and returns `last_succeeded_at` as
`last_synced_at`. `last_attempt_status` and `last_error_summary` stay internal,
like `fixture_sync_runs.error_summary` today.

The page keeps its `unavailable` state for a database outage. A competition
with `last_succeeded_at IS NULL` renders "尚未同步" (or the existing empty
state) rather than borrowing another competition's timestamp or the migration
time.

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
  human authorization), deploy ingest and read paths together, then delete the
  D-08 entry from `scripts/lib/matches-defect-cases.mjs` and move the test to
  `behavior/`.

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

The timestamp half of D-08 is independent of the missing table and is fixed:

* `fixtures.last_synced_at` and `fixtures.updated_at` now only move forward.
  Replaying an older batch after a newer run no longer lowers them.
* `competitions.updated_at` uses a monotonic `CASE` so an older batch cannot
  move the catalogue timestamp backwards either.

These are covered by
`tests/matches/behavior/fixture-timestamps-monotonic.test.mjs`.

## Blocked remainder

The public per-competition `last_synced_at` stays run-global and D-08 remains
reproducible until the migration above is approved and applied. The defect
runner marks the case `blocked: awaiting schema: competition_sync_state`, and
`lib/matches/public.server.ts` carries the reason inline. No migration file is
added by this phase.
