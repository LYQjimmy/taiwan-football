# Matches quota governance — design (Phase 1A-6a)

Status: **design only**. No product code, schema, migration, deployment
configuration or provider call is changed by this document. Implementation is
Phase 1A-6b and requires a separate review.

Audit reference: [`matches-audit.md`](./matches-audit.md) M-09, M-10, M-11,
M-24–M-29, and the Phase 1 budget criteria in §7.2.A.3.

Branch: `feature/matches-p1a6a-design`, based on
`origin/development` @ `e038b8d696838eac8ea267a55e56e311ae5ef5e3` (PR #15 merged).
The branch also contains the earlier base `d400ef827257f5ecbba69e19081be2abaff5ac2d`.

| Revision | Change |
| --- | --- |
| v1 | Initial design (D1 + Sites Worker + run envelope). |
| v2 | R-01 `/status` formula; R-02 reservation idempotency, replay, lost response, conflicting parameters, cross-instance use; R-03 used / reserved / external separation, no aggregate-only release, purpose-counter reconciliation, limit decrease; R-04 two-phase claim (catalog then exact plan) and bootstrap, subrequest recount for every path; R-05 cross-instance lease, global pacing, fixed required-season set before any reduction. §9/§11 arithmetic and cron limits corrected; API-Football and football-data policies separated; test matrix extended. |
| v3 | R-06 `/status` arithmetic unified (`requests.current` is used, headers are remaining); R-07 lease fencing and joint lease+reservation validation, no re-acquisition after expiry, Claim B denial still settles A, `counter_mismatch` guard, settlement atomicity and replay under a valid epoch, zero HTTP calls vs zero billable requests; R-08 no automatic reclamation of abnormal reservations in 1A-6b, lease expiry never refunds; R-09 `external_upper` as a conservative upper bound with monotonic observations and an explicit guarantee boundary. Mode A only; cross-day settlement, zero-overlap seasons, plan↔result mapping and per-path caps made explicit. |
| v4 (errata) | No design expansion. Adds the binding 1A-6b acceptance conditions G-01–G-03 (zero-row `UPDATE` is not a rollback; full-ingest idempotency with no ungoverned bypass; cross-round pacing, football-data-only path and per-fetch lease/subrequest guards), unifies the settlement-replay, cross-day and counting vocabulary, and renumbers the provisional ledger migration to `0005` (`0004` is reserved for the Codex historical snapshot). |
| v5 (errata) | No design expansion. Records the binding **1A-6b-2** acceptance conditions G-04–G-07: an anomalous quota observation is never downgraded to a network failure; Ingest computes the canonical digest itself; every fetch reads a live trusted clock; and the final run/competition/ledger batch is guarded as one transaction. Also fixes the replay trust boundary: a caller-supplied digest is an idempotency key, not proof that the payload is unchanged. |

## Errata — mandatory 1A-6b acceptance conditions (G-01–G-03)

These are acceptance conditions, not new features. They close the ways an
implementation could follow the SQL sketches and still spend or report wrongly.
Each is testable and blocks 1A-6b sign-off.

**G-01 — a zero-row guarded `UPDATE` is not a rollback.**
`db.batch()` rolls back on an **error**, not on a statement that matches no row.
If the guarded debit or the settlement transition updates zero rows, the rest of
the batch still commits. Therefore:

* the affected-row count of every guarded mutation must be read from the batch
  result and checked before the endpoint answers;
* an invalid settlement must never install a success state: `state = 'settled'`
  is only meaningful together with a non-null `ledger_applied_at`, and the
  response is `2xx` only when both are present for that reservation;
* a zero-row transition answers `409`/`500` and must not be recorded as spent
  quota or as a `succeeded` run;
* cross-batch non-atomicity remains: fixture chunks committed by earlier
  `db.batch()` calls are **not** rolled back by a later failure. §7.3 claims
  atomicity only for the final batch (run row, competition state, ledger).

**G-02 — full-ingest idempotency and no ungoverned bypass.**

* Ingest is idempotent over the whole payload, keyed by a **stable `runId` plus
  a digest of the canonical payload**. The sidecar generates `runId` once per
  run and reuses it for claims, retries and settlement; the same digest replays
  the original summary and re-settles nothing; the same `runId` with a
  different digest is `409 run_conflict`.
* Once governance is enabled for the deployment (configuration, not "the
  payload happens to include quota data"), a missing, empty or incomplete
  `quota` array is rejected (`quota_required`). Omitting quota data is **not**
  a valid way to ingest fixtures.
* Lease invalidation applies to every settlement (§7.3): an old owner cannot
  re-consume an envelope by replaying an old payload or retrying after expiry.

**G-03 — cross-round pacing, football-data-only path, per-fetch guards.**

* Pacing and the lease are **global across rounds**, not per run: a new
  invocation must not reset the 7 s / 10-per-minute window, and two runs must
  never overlap (§7.1, §7.6).
* The football-data-only path (API-Football key absent) still uses the
  subrequest guard and per-minute pacing; it simply makes no claim and spends
  no API-Football unit.
* Before **every** `fetch()` the run checks the lease deadline and the
  remaining subrequest budget. A call that could outlive the lease, or that
  would exceed the sidecar's 50 subrequests, is not started.

**Terminology (one meaning in §5, §7.3, §7.7, §8).**

* *Settlement replay* — under the **same live lease epoch**, a repeat of a
  settled envelope returns the original success and applies no counter twice;
  after the epoch changed it is `lease_lost` and applies nothing.
* *Cross-day settlement* — every envelope settles against its own `quota_day`;
  the payload day must match (`day_mismatch`); a run never mixes days and an
  unsettled old-day envelope is never credited to the new day.
* *Zero billable requests* — no request that counts against the daily quota
  (only `/status` is in this class).
* *Zero provider HTTP calls* — no `fetch()` at all. It implies zero billable
  requests; the converse is false.

### Errata v5 — mandatory 1A-6b-2 acceptance conditions (G-04–G-07)

These are acceptance conditions for the sidecar/ingest round. Like G-01–G-03
they are testable and block 1A-6b-2 sign-off. None of them expands this round's
scope (the ledger core and its tests).

**G-04 — an anomalous quota observation is not a network failure.**
A sample that is internally contradictory (`used > limit`, `remaining > limit`),
attributed to the wrong UTC day, or a newer same-day counter regression is an
*invalid observation* (`observation_invalid` / `day_mismatch`), not a transient
error. The sidecar must fail closed for that claim: no unclaimed provider call,
no retry classified as a network failure, and no fallback to
`quota_observation_degraded` or "proceed on the ledger". Only a genuinely
unreachable `/status` may take the degraded path, and only when a same-day
ledger row already exists (Q-36/Q-37).

**G-05 — Ingest computes the canonical digest itself.**
The settlement `payloadDigest` must be derived by Ingest from the canonical
payload it is about to send — runId, every envelope, `consumed`, `planDigest`,
the reported item prefix and `providerRemainingAfter` — through one shared
canonicalization function. It is never an opaque caller/field value that is
trusted as proof of payload identity. The Ledger additionally re-derives the
plan from `plan_items` and compares the recorded envelope fields on replay
(R-06); the digest remains an idempotency key only.

**G-06 — every fetch uses a live trusted clock.**
The quota day, lease deadline, pacing window and `observed_at` must be read from
a live clock at the moment of the operation, not cached at run start or supplied
by the caller. A clock skew and a run crossing `00:00 UTC` are detected before
the claim and before each fetch.

**G-07 — the final batch is one guarded transaction.**
The last settlement batch — run row, `competition_sync_state` and the Ledger
envelopes — must be atomic and guarded like the Ledger settlement: an
in-transaction assertion that rolls back on any partial or raced set, and no
`succeeded` run unless every envelope ended settled with `ledger_applied_at`.
A post-commit row-count check is not sufficient (G-01). Fixture chunks committed
by earlier batches stay outside that guarantee and must be reported `partial`.

---

## 1. Problem statement

The daily quota is currently an unmanaged side effect of the cron schedule.

| Fact (verified from code) | Location |
| --- | --- |
| One round costs 1 `/leagues` + one `/fixtures` per league-season. 19 API-Football league IDs are declared, so a single-season round is **20** requests. | `lib/matches/catalog.ts`, `matches-sidecar/src/index.ts:331-503` |
| All overlapping seasons are requested, so a double-season round is 1 + 38 = **39** requests. | `matches-sidecar/src/index.ts:301-325, 404-435` |
| The worker runs **4 rounds/day** (`17 0,6,12,18 * * *`), i.e. 80 requests/day single-season and 156/day under the double-season assumption. | `matches-sidecar/wrangler.jsonc:19` |
| Nothing checks `x-ratelimit-requests-remaining`, nothing records spend, nothing refuses a run, and nothing is shared between schedule, retry and manual runs. | `matches-sidecar/src/index.ts:331-503` |
| Requests are paced at 7 s (≈8.6/min) against a 10/min cap, with no coordinator and no 429 handling. | `matches-sidecar/src/index.ts:299, 437-439`; audit M-24, M-26 |

Consequences:

1. A retry or a manual rerun silently spends the remainder of the day.
2. A partial run is reported per competition, but there is no record of "we did
   not ask the provider because the budget was gone", so the product can look
   healthy while a required competition was never fetched.
3. Concurrent cron invocations (or cron + manual) can interleave and overflow
   the same allowance.
4. Nothing reconciles the local view of spend against the provider's own
   counter, so drift (another client, another API-SPORTS sport, a dashboard
   test) is invisible.

Phase 1A-6 is a **daily ledger** that is authoritative for this project, is
shared by every caller, and fails closed. It is not a billing system and does
not model the provider exactly; it aims to never overspend and to correct
itself from the provider's own numbers.

---

## 2. Verified provider facts

Checked 2026-12-12 against primary sources (§15). Anything unverified is listed
in §14.

### 2.1 API-Football (direct API-SPORTS dashboard subscription)

| Fact | Value / behaviour |
| --- | --- |
| Free plan | 100 requests/day, 10 requests/minute |
| Paid plans | Pro 7,500/day @300/min; Ultra 75,000/day @450/min; Mega 150,000/day @900/min |
| Daily reset | **00:00:00 UTC**, daily; **unused requests are lost** |
| Daily headers | `x-ratelimit-requests-limit` (allocation), `x-ratelimit-requests-remaining` (**remaining**) |
| Per-minute headers | `X-RateLimit-Limit`, `X-RateLimit-Remaining` (**remaining**) |
| Header presence | Not guaranteed on rejected responses; a client must tolerate missing headers |
| `/status` | Free (does not consume the daily quota) |
| Metering unit | One request per HTTP call; no documented partial charge |
| Over-limit | Per-minute overage → `429`; daily exhaustion → `200` with `errors` and an empty `response`; repeated bursts can trigger a firewall block by key **and** IP, without notice |

**R-01 — the `/status` formula.** `requests.current` is the number of requests
**already used**, and `requests.limit_day` is the allocation. Therefore:

```
provider_used      = requests.current                       // used, not remaining
provider_limit     = requests.limit_day
provider_remaining = requests.limit_day - requests.current  // remaining
```

Do **not** read `requests.current` as a remaining count, and do not confuse it
with the header `x-ratelimit-requests-remaining`, which is already a remaining
count. The two sources are reconciled through `provider_used` (§7.5), never by
adding or subtracting them directly.

The reset instant is a **UTC day boundary**, not "24 h after the last run".
A ledger keyed by `YYYY-MM-DD` UTC matches the provider. The current cron runs
at 18:17, 00:17, 06:17 and 12:17 UTC, and the longest run is ~260 s, so no
scheduled run straddles the boundary. A manual run can, and must be stopped at
the boundary rather than charged to the wrong day.

### 2.2 football-data.org (v4, free plan)

| Fact | Value / behaviour |
| --- | --- |
| Free registered plan | **10 requests/minute**; no daily request cap is published for registered clients |
| Anonymous | 100 requests / 24 h, list resources only |
| Throttle model | Rolling rate window, not a daily quota |
| Response headers | `X-RequestsAvailable` (**remaining**), `X-RequestCounter-Reset` (**seconds until the counter resets**) |
| Metering unit | One request per HTTP call |

**The two providers do not share a policy model.** API-Football is
`daily + per-minute`; football-data is `per-minute only`. The ledger therefore
carries an explicit `enforcement` mode per provider (§6.3), and
"unknown daily limit" blocks API-Football while it does not block
football-data. This distinction is a design requirement, not an implementation
detail: a single "daily unknown → refuse" rule would disable a working
provider, and a single "no limit → allow" rule would silently uncap
API-Football.

---

## 3. Platform facts and limits

### 3.1 Storage

| Product | Atomicity | Durability / consistency | Free-tier quota | Deployment cost |
| --- | --- | --- | --- | --- |
| **D1** | `BEGIN`/`COMMIT` rejected; `db.batch([...])` runs in one SQLite transaction; a guarded `UPDATE … WHERE … RETURNING` is the documented pattern for debiting a balance without a read-then-write race. One database is single-threaded and processes queries one at a time. | Strongly consistent on the single primary; read replication is opt-in and would need session/bookmark reads for the ledger. | 5 M rows read/day, 100 k rows written/day, 5 GB/account, 500 MB/database, 10 databases, 50 queries per Worker invocation, 6 simultaneous connections, 30 s max query | **None** — database, binding and migration path already exist |
| **Durable Objects (SQLite)** | Single-threaded per object; `transactionSync()` allows read-and-branch inside one transaction; storage is transactional. | Strongly consistent per object; alarms at-least-once with 6 retries; 15 min alarm wall time. | 100 k requests/day, 5 M rows read/day, 100 k rows written/day, 5 GB storage, 100 classes | New class, new binding, DO migration, second source of truth next to D1 |
| **Workers KV** | None. Documented as "not ideal … where you need support for atomic operations". | Eventually consistent; up to 60 s+ elsewhere; negative lookups cached. | 100 k reads/day, 1 k writes/day, **1 write/s per key** | Small, but unusable as a counter |
| **Queues / Workflows** | n/a | At-least-once delivery; new product and consumer | Queue has free limits, but the ledger still needs a store | New product, no atomic counter |
| **Cache API / R2** | n/a | Per-colo and evictable / object store | n/a | Not a ledger |

### 3.2 Workers and Cron Triggers (official limits)

| Limit | Workers Free | Workers Paid |
| --- | --- | --- |
| Subrequests per invocation | **50** | 10,000 (up to 10 M) |
| CPU per HTTP request | 10 ms | 5 min max (default 30 s) |
| CPU per Cron Trigger | **10 ms** | 5 min, default 30 s for intervals **under 1 hour**; **default 15 min for intervals of 1 hour or more** |
| Cron wall time | **15 min** | 15 min |
| Cron Triggers per account | **5** | 1,000 |
| Cron schedule timezone | UTC | UTC |
| Simultaneous outgoing connections | 6 | 6 |
| `waitUntil()` extension | up to 30 s after the response/disconnect | same |
| D1 queries per invocation | 50 | 1,000 |

Consequences for this project:

* The cron interval is 6 h (≥ 1 h), so on Workers Paid the CPU default is
  15 min, and the 15 min wall time is the binding limit for a 259 s run.
* A Cron Trigger has no built-in mutex; overlapping invocations are possible.
  The coordination must come from the ledger (§7.1), not from the schedule.
* The Free-plan CPU limit (10 ms) is the *most likely* blocking constraint for
  the current sidecar, and it is unmeasured (§14, U-05). It is independent of
  quota governance.
* The 50-subrequest ceiling is what dictates the reservation granularity
  (§7.2) and the per-path accounting (§11).

---

## 4. Architecture options

### A. D1 ledger written by the Sites Worker (recommended)

New tables in the existing D1 database. The sidecar claims through one internal
HTTPS endpoint on the Sites Worker and settles inside the existing ingest
request. The Sites Worker remains the only writer.

* Atomicity: guarded `UPDATE … RETURNING` + `db.batch()`.
* Consistency: one primary, single-threaded, serialised writes.
* Cost: no new products, bindings or deployment targets.
* Cost per run: **+1 subrequest** (claim). Settlement rides on the ingest POST.
* Failure domain: unchanged (the sidecar already cannot complete a run without
  the Sites Worker).

### B. D1 ledger written directly by the sidecar

Add a D1 binding to `matches-sidecar/wrangler.jsonc`.

* Saves 1 subrequest.
* Gives the sidecar a second write path into D1, bypassing the ingest
  validation boundary established in Phase 1A-4b.
* Manual runs triggered from the Sites side would create two writers with
  different code paths. Rejected.

### C. Durable Object counter

A `QuotaLedger` DO keyed by `provider:day`, with an alarm at 00:00 UTC.

* Best-in-class atomicity and per-object serialisation; alarms make the reset
  self-driving.
* Adds a class, a binding, a DO migration, a spending-limit decision and a
  second consistency domain. The fixture ledger lives in D1; splitting quota
  from `fixture_sync_runs` means reconciliation joins two systems that can
  diverge during an incident.
* Every reserve/settle becomes an RPC that also counts against the Worker
  subrequest budget, so it does not solve the 50-subrequest constraint.
* Justified only if the ledger needed multi-step read-then-branch logic inside
  one transaction. A single guarded `UPDATE` already covers the counter.

### D. Workers KV counter

Rejected: no atomicity, 1 write/s/key, up to 60 s staleness, negative caching.
Read-modify-write on KV is a guaranteed double-spend under concurrent runs.
KV Instant is private beta and not a dependency we may take.

### E. Do nothing (rely on the provider's 429)

Rejected: the provider documents that bursts can cause a firewall block by key
**and** IP, and daily exhaustion returns HTTP 200 with an empty body. "Let the
provider say no" converts a recoverable budget problem into an outage that also
affects any other tool using the key.

### Comparison

| Criterion | A (D1 + Sites) | B (D1 + sidecar) | C (DO) | D (KV) | E (none) |
| --- | --- | --- | --- | --- | --- |
| Atomic debit without race | Yes | Yes | Yes | No | No |
| Durable across restarts | Yes | Yes | Yes | Yes | n/a |
| Safe with concurrent runs | Yes (lease + guard) | Yes | Yes | No | No |
| Extra free-tier cost | ~0 | ~0 | 100 k req/day, 100 k writes/day | 1 k writes/day | 0 |
| Extra subrequests/run | 1 | 0 | 1–2 | 1–2 | 0 |
| New deployment surface | No | Binding | Class + binding + migration | Binding | No |
| Single source of truth with runs | Yes | Yes | No | No | n/a |
| Verdict | **Adopt** | Reject | Reject (keep as fallback) | Reject | Reject |

---

## 5. Recommended architecture and order of operations

**R-04 — one order, no branch-specific ordering.** Every run follows the same
sequence. Steps marked *optional* are skipped only when their precondition is
already satisfied, and each skip is recorded in the run.

```
0. preflight (no network): secrets, ingest URL, clock, subrequest budget
1. /status            (*optional*, free)  → provider_used, provider_limit
2. claim A            (1 call)            → lease + observation + catalog envelope (1)
3. /leagues           (1 unit, envelope A)→ catalog; failure settles A and stops
4. requiredPlan       (no network)        → every overlapping league/season + digest
5. claim B            (1 call)            → fixture envelope (|requiredPlan| units)
6. fixture loop       (N units)           → 7 s pacing, envelope accounting
7. football-data      (M units)           → separate provider, no daily cap,
                                             audit-only + per-minute pacing
8. ingest + settlement (1 call)           → fixtures, run, competition state,
                                             envelopes A and B settled exactly once
```

The catalog cannot be skipped or reordered: `apiFootballSeasonsForWindow`
derives the season years from `season.start`/`season.end` in the `/leagues`
response (`matches-sidecar/src/index.ts:301-325, 349-435`), so the exact
required plan is unknowable before the catalog. Equally, `/leagues` is itself a
provider request, so it cannot legally happen before a claim (I-1). Hence the
two-phase claim: **one unit for the catalog, then the exact plan's units for the
fixtures**. A run that cannot claim phase A makes no provider call at all.

```
scheduled() ─┐
manual run ──┼─► runMatchSync(purpose)
retry ───────┘        │
                      │ 0. preflight (secrets, URL, subrequest budget)
                      ▼
              [needsObservation?] ──yes──► GET /status (free)
                      │                        │ provider_used = requests.current
                      │                        │ remaining     = limit_day − current
                      ▼                        ▼
              POST /quota/claim  { phase: 'catalog', provider, purpose,
                                   ownerToken, requested: 1, requestDigest,
                                   observation? }
                      │  ← { granted, reservationId, leaseUntil, remaining,
                      │      limit, reason, ledgerView }
                      │  (one batch: day row + observation + lease + reconcile +
                      │   guard + reservation + debit; denied ⇒ no provider call)
                      ▼
              GET /leagues (1 unit charged to envelope A)
                      │  failure ⇒ settle A with consumed = 1,
                      │             report catalog_unavailable, stop
                      ▼
              requiredPlan = every (league, season) overlapping the 42-day window
              planItems    = canonical JSON of requiredPlan
              planDigest   = hash(provider, day, planItems)
                      │  empty plan → no claim B, no fixtures, report
                      │  no_required_seasons (legal empty success)
                      ▼
              POST /quota/claim  { phase: 'fixtures', requested: |requiredPlan|,
                                   planDigest, same ownerToken, observation? }
                      │  ← granted (exact set) | denied
                      │     Mode A only: zero fixture calls, everything
                      │     quota_denied; envelope A is still settled
                      ▼
              for each planned item:
                   00:00 UTC reached?       → stop, mark quota_day_boundary
                   per-minute header low?   → wait, then continue
                   GET /fixtures (1 unit)   → record outcome + remainingAfter
                      ▼
              football-data (6 calls, no daily cap, 10/min, AUDIT ONLY)
              │  no claim: there is no daily total to guard, so the ledger
              │  records the last observed header and never blocks on it
                      ▼
              POST /api/internal/matches-sidecar/ingest
                   payload.quota = [
                     { reservationId: A, ownerToken, consumed: 1, ... },
                     { reservationId: B, ownerToken, consumed, planDigest, ... }
                   ]
                   → settlement requires the owner to still hold the same
                     lease epoch; otherwise 409 lease_lost and the reservation
                     stays reserved
                   → each envelope settled exactly once in the same request
                   → fixtures, run, state and ledger commit atomically
                   → on failure nothing is written and both stay reserved
                     until the end of their quota day (§7.4)
```

Reservation ids are **deterministic**: `reservationId = hash(ownerToken,
purpose, provider, quotaDay, phase)`. A retry of the same claim therefore
reuses the same id without the caller having to remember it, and a second
envelope for the same phase is impossible. `requestDigest` covers the caller's
inputs so a conflicting retry is detected (§7.2).

### Invariants

| ID | Invariant |
| --- | --- |
| I-1 | No provider request is made unless an unconsumed unit was claimed **before** the request, in a durable store. |
| I-2 | `reserved` decreases only through a legitimate settlement that carries a consumed count. There is **no automatic release** in 1A-6b: a timeout, crash, lease expiry or missing settlement leaves the units reserved until the end of their quota day. |
| I-3 | `used + reserved + external_upper ≤ limit_total − safety_buffer` holds for every committed state in which `limit_total` is known, except when `overcommitted = 1`; in that state all new claims are denied. `external_upper` is the conservative upper bound from §7.5. |
| I-4 | A ledger day is append-only after it closes; a settlement applies to its reservation's own day and never credits a later day. |
| I-5 | Any doubt — missing secret, unreachable ledger, unknown limit (daily-enforced provider), unparsable provider answer — stops the run before the first provider call. |
| I-6 | Every settlement and every ledger mutation is idempotent under replay **while the owner still holds the same lease epoch**; the same reservation can move `reserved → used` at most once. |
| I-7 | The required-season set is computed and hashed **before** any claim for fixtures; anything not requested is reported as not attempted. |
| I-8 | A reservation is valid only together with the lease epoch that created it. Once its lease expires — whether or not another owner takes over — the previous owner can neither spend, settle nor renew. |
| I-9 | A provider observation is applied only if it is newer than the stored one. Stale `/status` or header values never overwrite a newer observation. |
| I-10 | The guarantee is limited to callers that use this ledger. External clients sharing the same provider key are detected by reconciliation but cannot be controlled by it. |

Because of I-2, the ledger can only ever be **over-conservative**: a lost
settlement costs budget for the rest of the day, and can never cause a second
spend of the same unit.

---

## 6. Data model (proposed; not applied)

Additive migration `drizzle/0005_match_quota_ledger.sql` (provisional number),
local verification only. `0004` is reserved for the Codex historical snapshot
and is not created by this design. No existing table or applied migration is
modified.

### 6.1 Ledger

```sql
CREATE TABLE `quota_ledger` (
  `provider`            text    NOT NULL,          -- 'api_football' | 'football_data'
  `quota_day`           text    NOT NULL,          -- 'YYYY-MM-DD' in UTC
  `enforcement`         text    NOT NULL,          -- 'daily' | 'rate_only'
  `limit_total`         integer,                   -- NULL only when enforcement = 'rate_only'
  `used`                integer NOT NULL DEFAULT 0,   -- confirmed ours
  `reserved`            integer NOT NULL DEFAULT 0,   -- ours, unsettled (may still be spent)
  `external_upper`      integer NOT NULL DEFAULT 0,   -- conservative upper bound, not ours
  `unused_returned`     integer NOT NULL DEFAULT 0,   -- returned by a legitimate settlement
  `used_schedule`       integer NOT NULL DEFAULT 0,
  `used_retry`          integer NOT NULL DEFAULT 0,
  `used_manual`         integer NOT NULL DEFAULT 0,
  `reserved_schedule`   integer NOT NULL DEFAULT 0,
  `reserved_retry`      integer NOT NULL DEFAULT 0,
  `reserved_manual`     integer NOT NULL DEFAULT 0,
  `provider_used`       integer,                   -- last authoritative observation
  `provider_limit_seen` integer,
  `observed_at`         text,
  `observation_source`  text,                      -- 'status' | 'header' | 'config'
  `overcommitted`       integer NOT NULL DEFAULT 0,   -- committed + external exceeds the limit
  `counter_mismatch`    integer NOT NULL DEFAULT 0,
  `updated_at`          text NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`provider`, `quota_day`),
  CHECK (`used` >= 0 AND `reserved` >= 0 AND `external_upper` >= 0 AND `unused_returned` >= 0),
  -- The limit check is skipped while `overcommitted = 1`: an external client or a
  -- limit decrease can leave committed usage above the limit, and that state must
  -- be representable (it blocks new claims) instead of raising a constraint error.
  CHECK (`overcommitted` = 1 OR `limit_total` IS NULL
         OR `used` + `reserved` + `external_upper` <= `limit_total`),
  -- The purpose-counter sums are NOT enforced as CHECK constraints on purpose:
  -- a drift detected by a CHECK would abort the whole ingest batch and lose
  -- fixture data. Instead the settlement/claim recompute `counter_mismatch`
  -- (§7.3 statement 4) and that flag blocks every new claim, so the data is
  -- kept and the fault is visible. The batch still writes totals that satisfy
  -- `used >= 0`, `reserved >= 0`.
  CHECK (`enforcement` IN ('daily','rate_only')),
  CHECK (`enforcement` = 'rate_only' OR `limit_total` IS NOT NULL OR `used` + `reserved` + `external_upper` = 0)
);
```

### 6.2 Reservations

```sql
CREATE TABLE `quota_reservations` (
  `reservation_id`           text PRIMARY KEY,       -- deterministic: hash(owner, phase, ...)
  `provider`                 text NOT NULL,
  `quota_day`                text NOT NULL,
  `purpose`                  text NOT NULL CHECK (`purpose` IN ('schedule','retry','manual')),
  `phase`                    text NOT NULL CHECK (`phase` IN ('catalog','fixtures')),
  `owner_token`              text NOT NULL,          -- run instance that owns the envelope
  `lease_epoch`              text NOT NULL,          -- acquired_at of the lease at claim time
  `requested`                integer NOT NULL CHECK (`requested` > 0),
  `request_digest`           text NOT NULL,          -- idempotency key over all claim inputs
  `plan_digest`              text,                   -- required for phase = 'fixtures'
  `plan_items`               text,                   -- canonical JSON array, same phase
  `settlement_digest`        text,                   -- digest of the canonical ingest payload (G-02)
  `consumed`                 integer CHECK (`consumed` IS NULL OR `consumed` BETWEEN 0 AND `requested`),
  `provider_remaining_after` integer,
  `state`                    text NOT NULL CHECK (`state` IN ('reserved','settled')),
  `debited`                  integer NOT NULL DEFAULT 0,   -- ledger debit applied
  `ledger_applied_at`        text,                          -- settlement applied to the ledger
  `run_id`                   text,
  `created_at`               text NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `expires_at`               text NOT NULL,
  `settled_at`               text,
  FOREIGN KEY (`provider`, `quota_day`) REFERENCES `quota_ledger`(`provider`, `quota_day`),
  CHECK (`phase` = 'catalog' OR (`plan_digest` IS NOT NULL AND `plan_items` IS NOT NULL))
);

-- One envelope per phase per run instance. A replay uses the same deterministic
-- id; a second envelope for the same phase is a bug, not a second grant.
CREATE UNIQUE INDEX `quota_reservations_owner_phase_idx`
  ON `quota_reservations`(`owner_token`, `phase`);
CREATE INDEX `quota_reservations_open_idx`   ON `quota_reservations`(`state`, `expires_at`);
CREATE INDEX `quota_reservations_day_idx`    ON `quota_reservations`(`provider`, `quota_day`, `state`);
```

### 6.3 Semantics

| Column | Meaning | Never means |
| --- | --- | --- |
| `used` | API-Football requests this project has confirmed it spent (football-data is audit-only, §7.5) | "remaining" |
| `reserved` | Units claimed by an open envelope; the run may still spend them. Never reduced without a settlement. | "wasted" or "free to reuse" |
| `external_upper` | `max(0, provider_used − used)`: a conservative **upper bound** on spend at the provider that the ledger cannot attribute to itself. It may double-count unsettled units. | "our spend" or an exact measurement |
| `unused_returned` | Units given back by a legitimate settlement (`requested − consumed`); audit only | Part of `reserved` |
| `lease_epoch` | `pipeline_leases.acquired_at` at the moment the reservation was created; the fence that binds a reservation to one lease | A user-visible id |
| `settlement_digest` | Digest of the canonical ingest payload that settled this envelope (G-02) | A claim-time `request_digest` |
| `enforcement` | `daily` for API-Football, `rate_only` for football-data | A per-provider constant in code |
| `overcommitted` | Observed limit or external upper bound leaves no room; blocks new claims | A reason to cancel live reservations |

Rows: ≈ 4 scheduled reservations + a few manual per day, well under the 100 k
rows written/day and 5 M rows read/day FREE limits. The ingest path already
chunks at 75 statements per `db.batch()` (`lib/matches/ingest.server.ts:55-59`).

---

## 7. Atomic reservation, settlement and reconciliation

### 7.1 Cross-instance lease and fencing (R-05, R-07)

A Cron Trigger has no mutex, and a manual run can start while a scheduled run
is in flight. The lease is acquired **inside the same transaction as the
reservation**, so no extra subrequest is needed and no instance can reach the
provider without holding it. `pipeline_leases` (`db/schema.ts:314-319`) is
reused with the fixed name `matches-sidecar-sync`; its `acquired_at` is the
**fence**.

```sql
-- Acquire for a new owner (free/expired) or renew the current owner (not yet
-- expired). The CURRENT owner cannot re-acquire its own expired lease: the
-- WHERE clause requires a live lease for the same token, so a dead run cannot
-- resurrect its spending right (and its old epoch) by claiming again.
INSERT INTO pipeline_leases (lease_name, owner_token, acquired_at, expires_at)
VALUES ('matches-sidecar-sync', ?owner, ?now, ?expires)
ON CONFLICT(lease_name) DO UPDATE
  SET owner_token = ?owner,
      -- Renewal keeps the fence; a different owner gets a new fence.
      acquired_at = CASE WHEN pipeline_leases.owner_token = ?owner
                         THEN pipeline_leases.acquired_at ELSE ?now END,
      expires_at = ?expires
  WHERE (pipeline_leases.expires_at < ?now
         AND pipeline_leases.owner_token <> ?owner)
     OR (pipeline_leases.owner_token = ?owner
         AND pipeline_leases.expires_at >= ?now)
RETURNING owner_token, acquired_at;
```

`RETURNING` empty → another instance holds a live lease, or **this owner's own
lease already expired**. Respond `{ granted: false, reason: 'sync_in_progress' }`
for a live foreign lease and `{ granted: false, reason: 'lease_expired' }` for
the expired-own case, and **make no provider call**. A retry after expiry needs
a fresh owner token — i.e. a new run — which takes over through the first
clause and gets a new epoch. When a new owner takes over an expired lease, its
`acquired_at` differs from every reservation created by the old owner, so the
old owner's reservations become unsettleable (I-8).

**Joint validation.** A reservation is never valid on its own. Every settlement
requires all of:

1. `quota_reservations.owner_token = ?owner`;
2. `pipeline_leases.owner_token = ?owner`;
3. `pipeline_leases.acquired_at = quota_reservations.lease_epoch` (the fence
   stored when the reservation was created);
4. `pipeline_leases.expires_at > ?now`.

A lease takeover therefore invalidates every earlier envelope even if the old
owner still has the token. The old owner cannot settle, cannot spend (the claim
guard applies the same check), and cannot renew (the WHERE clause).

Lease TTL is 20 min (> the 15 min cron wall and > the 259 s run); it is renewed
by claim B and, if needed, between plan items. The run releases the lease only
after settlement, and only when no open reservation of that owner remains. If
settlement never arrives, the lease expires and the reservation is **not**
released (§7.4).

The lease is also the **global rate-limit coordinator for this project**: with
one run in flight, the provider sees a single 6–7 s request stream, which is the
only way to stay under 10/min without a per-request round trip to D1. It does
**not** control other clients using the same key (§7.5, I-10).

### 7.2 Claim (one `db.batch()`, one transaction)

A run calls the endpoint twice: `phase: 'catalog'` (1 unit) and
`phase: 'fixtures'` (|requiredPlan| units). The endpoint receives `provider`,
`purpose`, `phase`, `ownerToken`, `requested`, `planDigest` (fixtures phase
only), an optional fresh `observation`, and derives both `reservationId`
(deterministic) and `requestDigest` (over all inputs). `phase A` also acquires
the lease; `phase B` renews it for the same owner and never takes it from
another owner. All statements for one call run in one batch:

```sql
-- 0a. Create the day row. This is the bootstrap step: a claim must never
--     depend on a row that a previous run happened to create.
INSERT INTO quota_ledger (provider, quota_day, enforcement, limit_total, observation_source)
VALUES (?p, ?d, ?enforcement, ?observationLimit, 'claim')
ON CONFLICT (provider, quota_day) DO NOTHING;

-- 0b. Record the observation only if it is NEWER than the stored one. A stale
--     `/status` or header must never overwrite a newer observation (R-09).
--     `/status`: provider_used = requests.current (USED), limit = limit_day.
--     header:    provider_used = limit_day - x-ratelimit-requests-remaining.
--     external_upper is an upper bound: it does NOT subtract `reserved`, so an
--     unsettled reservation can make it look bigger. That is intentional.
UPDATE quota_ledger
SET provider_used = ?observationUsed,
    provider_limit_seen = COALESCE(?observationLimit, provider_limit_seen),
    limit_total = CASE
      WHEN ?observationLimit IS NOT NULL AND enforcement = 'daily'
        THEN ?observationLimit
      ELSE limit_total END,
    observed_at = ?observationAt,
    observation_source = ?observationSource,
    external_upper = MAX(0, ?observationUsed - used),
    overcommitted = CASE
      WHEN enforcement = 'daily'
       AND COALESCE(?observationLimit, limit_total) IS NOT NULL
       AND used + reserved + MAX(0, ?observationUsed - used)
           > COALESCE(?observationLimit, limit_total) THEN 1
      ELSE 0 END,
    updated_at = ?now
WHERE provider = ?p AND quota_day = ?d
  AND ?hasObservation = 1
  AND (observed_at IS NULL OR ?observationAt > observed_at);

-- 1. Lease (as in §7.1). If it returns nothing, the batch still commits 0a/0b;
--    the endpoint answers sync_in_progress and stops.
-- 2. Insert the reservation only if this owner holds a live lease and every
--    guard passes. The fence is READ from the lease row inside this same
--    transaction, never supplied by the caller: a retry after a takeover
--    therefore stores the new epoch, while an old reservation keeps the old one.
INSERT INTO quota_reservations
  (reservation_id, provider, quota_day, purpose, phase, owner_token, lease_epoch,
   requested, request_digest, plan_digest, plan_items, state, expires_at)
SELECT ?id, ?p, ?d, ?purpose, ?phase, ?owner,
       (SELECT acquired_at FROM pipeline_leases
        WHERE lease_name = 'matches-sidecar-sync'
          AND owner_token = ?owner AND expires_at > ?now),
       ?n, ?digest, ?plan, ?planItems, 'reserved', ?exp
FROM quota_ledger
WHERE provider = ?p AND quota_day = ?d
  AND counter_mismatch = 0
  AND EXISTS (SELECT 1 FROM pipeline_leases
              WHERE lease_name = 'matches-sidecar-sync'
                AND owner_token = ?owner
                AND expires_at > ?now)
  AND (
        enforcement = 'rate_only'
        OR (overcommitted = 0
            AND limit_total IS NOT NULL
            AND used + reserved + external_upper + ?n <= limit_total - ?buffer)
      )
  AND CASE ?purpose
        WHEN 'schedule' THEN used_schedule + reserved_schedule + ?n <= ?cap_schedule
        WHEN 'retry'    THEN used_retry    + reserved_retry    + ?n <= ?cap_retry
        ELSE                 used_manual   + reserved_manual   + ?n <= ?cap_manual
      END
  AND NOT EXISTS (SELECT 1 FROM quota_reservations WHERE reservation_id = ?id);

-- 3. Debit only the row this call actually created and owns. A replay finds
--    debited = 1 and changes nothing.
UPDATE quota_ledger
SET reserved = reserved + ?n,
    reserved_schedule = reserved_schedule + CASE WHEN ?purpose = 'schedule' THEN ?n ELSE 0 END,
    reserved_retry    = reserved_retry    + CASE WHEN ?purpose = 'retry'    THEN ?n ELSE 0 END,
    reserved_manual   = reserved_manual   + CASE WHEN ?purpose = 'manual'   THEN ?n ELSE 0 END,
    updated_at = ?now
WHERE provider = ?p AND quota_day = ?d
  AND EXISTS (SELECT 1 FROM quota_reservations
              WHERE reservation_id = ?id AND state = 'reserved' AND debited = 0
                AND owner_token = ?owner
                AND lease_epoch = (SELECT acquired_at FROM pipeline_leases
                                   WHERE lease_name = 'matches-sidecar-sync'
                                     AND owner_token = ?owner
                                     AND expires_at > ?now)
                AND request_digest = ?digest);

-- 4. Mark the debit applied (same transaction; a crash cannot split 3 and 4).
UPDATE quota_reservations
SET debited = 1
WHERE reservation_id = ?id AND debited = 0
  AND state = 'reserved' AND owner_token = ?owner
  AND lease_epoch = (SELECT acquired_at FROM pipeline_leases
                     WHERE lease_name = 'matches-sidecar-sync'
                       AND owner_token = ?owner
                       AND expires_at > ?now)
  AND request_digest = ?digest;

-- 5. Release the lease ONLY when a catalog claim was denied and no open
--    reservation of this owner remains. A denied FIXTURES claim must keep the
--    lease so the catalog envelope can still be settled (R-07).
DELETE FROM pipeline_leases
WHERE lease_name = 'matches-sidecar-sync'
  AND owner_token = ?owner
  AND ?phase = 'catalog'
  AND NOT EXISTS (SELECT 1 FROM quota_reservations
                  WHERE owner_token = ?owner AND state = 'reserved');

-- 6. Return the row for the response. Reading it inside the batch costs no
--    extra query and cannot race with another instance.
SELECT reservation_id, owner_token, lease_epoch, request_digest, state,
       requested, consumed, debited,
       (SELECT acquired_at FROM pipeline_leases
        WHERE lease_name = 'matches-sidecar-sync'
          AND owner_token = ?owner AND expires_at > ?now) AS live_epoch
FROM quota_reservations WHERE reservation_id = ?id;
```

The endpoint answers from statement 6's row:

| Observed row | Response |
| --- | --- |
| `state = 'reserved'`, owner/digest/epoch match | `granted: true` (idempotent replay returns the same envelope) |
| `state = 'settled'`, same id | `409 reservation_closed`; the grant cannot be replayed or re-debited |
| row exists, but the lease expired or changed epoch | `409 lease_lost`; the reservation is never debited again |
| row exists, digest or owner differs | `409 reservation_conflict`; no debit happened (statement 3 required equality) |
| no row | `granted: false` + reason (`quota_denied`, `quota_unknown`, `overcommitted`, `cap_exceeded`, `counter_mismatch`, `sync_in_progress`) |

**R-02/R-07 behaviours covered by this shape:**

* *Idempotent replay under a valid lease* — a retried claim with the same id and
  inputs returns the original grant without a second debit (statements 2–4 are
  keyed on `debited = 0`, the live lease row and `NOT EXISTS`). No caller ever
  supplies the fence, so a replay cannot inject a stale epoch.
* *Lost response* — the caller cannot distinguish "lost response" from "never
  sent", so it retries with the same deterministic id and gets the same answer.
* *Conflicting parameters* — same id with a different provider, day, purpose,
  count, owner or digest is a conflict, not a new grant.
* *Two instances, one envelope* — a second owner cannot take a live lease; after
  a takeover it has a different epoch and the old reservation cannot be spent or
  settled. The old owner also cannot re-acquire an expired lease (§7.1), so it
  can never regain a spending right it lost.
* *Denied claims are not persisted* — a later retry re-evaluates. Idempotency is
  a property of grants, not of refusals.
* *Zero HTTP calls vs zero billable requests* — a claim denial means **zero
  provider HTTP calls**. A run that only called the free `/status` made one HTTP
  call and **zero billable requests**. The two phrases are not interchangeable.

If the deployed SQLite build rejects `INSERT … SELECT` with an `ON CONFLICT`
clause, the same guarantees hold with `NOT EXISTS` (used above); no version
depends on UPSERT-with-SELECT.

### 7.3 Settlement (exactly once, per envelope, under the same lease)

The sidecar appends both envelopes to the existing ingest request, so
settlement costs no extra subrequest and is applied even when the catalog, some
competitions or football-data failed:

```
payload.quota = [
  { phase: 'catalog',  reservationId, ownerToken, consumed: 1,
    providerRemainingAfter },
  { phase: 'fixtures', reservationId, ownerToken, consumed, planDigest,
    providerRemainingAfter }
]
```

`consumed = 0` is valid for a fixtures envelope that was claimed but never used
(for example a `00:00 UTC` stop immediately after the claim); the whole envelope
is then returned via `unused_returned`. `consumed = 1` for the catalog envelope
even when `/leagues` returned an error, because the call was attempted.

`lib/matches/ingest.server.ts` settles each envelope with these statements, all
appended to the **same `db.batch()`** that writes fixtures, the run row and the
competition state:

```sql
-- 1. Transition once, but only while the owner still holds the SAME live lease
--    epoch. A replay finds state='settled' and matches nothing; an expired or
--    taken-over lease finds no row and the endpoint answers lease_lost.
UPDATE quota_reservations
SET state = 'settled', consumed = ?consumed, settled_at = ?now,
    provider_remaining_after = ?remaining, run_id = ?runId,
    settlement_digest = ?payloadDigest
WHERE reservation_id = ?id AND state = 'reserved' AND owner_token = ?owner
  AND quota_day = ?payloadDay
  AND lease_epoch = (SELECT acquired_at FROM pipeline_leases
                     WHERE lease_name = 'matches-sidecar-sync'
                       AND owner_token = ?owner
                       AND expires_at > ?now)
RETURNING requested, purpose, provider, quota_day, lease_epoch;

-- 2. Move reserved → used exactly once, keyed on ledger_applied_at.
--    requested/purpose/provider/quota_day are read from the ROW with scalar
--    subqueries (statement 1's RETURNING cannot be fed into statement 2 inside
--    one batch), so the payload only supplies consumed + remaining. The
--    provider/day in the WHERE come from the same row, which is why a payload
--    for another day can never move a counter.
UPDATE quota_ledger
SET used = used + (SELECT consumed FROM quota_reservations WHERE reservation_id = ?id),
    reserved = reserved - (SELECT requested FROM quota_reservations WHERE reservation_id = ?id),
    used_schedule = used_schedule + CASE WHEN (SELECT purpose FROM quota_reservations WHERE reservation_id = ?id) = 'schedule'
                                         THEN (SELECT consumed FROM quota_reservations WHERE reservation_id = ?id) ELSE 0 END,
    used_retry    = used_retry    + CASE WHEN (SELECT purpose FROM quota_reservations WHERE reservation_id = ?id) = 'retry'
                                         THEN (SELECT consumed FROM quota_reservations WHERE reservation_id = ?id) ELSE 0 END,
    used_manual   = used_manual   + CASE WHEN (SELECT purpose FROM quota_reservations WHERE reservation_id = ?id) = 'manual'
                                         THEN (SELECT consumed FROM quota_reservations WHERE reservation_id = ?id) ELSE 0 END,
    reserved_schedule = reserved_schedule - CASE WHEN (SELECT purpose FROM quota_reservations WHERE reservation_id = ?id) = 'schedule'
                                         THEN (SELECT requested FROM quota_reservations WHERE reservation_id = ?id) ELSE 0 END,
    reserved_retry    = reserved_retry    - CASE WHEN (SELECT purpose FROM quota_reservations WHERE reservation_id = ?id) = 'retry'
                                         THEN (SELECT requested FROM quota_reservations WHERE reservation_id = ?id) ELSE 0 END,
    reserved_manual   = reserved_manual   - CASE WHEN (SELECT purpose FROM quota_reservations WHERE reservation_id = ?id) = 'manual'
                                         THEN (SELECT requested FROM quota_reservations WHERE reservation_id = ?id) ELSE 0 END,
    unused_returned = unused_returned
                      + ((SELECT requested FROM quota_reservations WHERE reservation_id = ?id)
                       - (SELECT consumed  FROM quota_reservations WHERE reservation_id = ?id)),
    updated_at = ?now
WHERE provider = (SELECT provider  FROM quota_reservations WHERE reservation_id = ?id)
  AND quota_day = (SELECT quota_day FROM quota_reservations WHERE reservation_id = ?id)
  AND EXISTS (SELECT 1 FROM quota_reservations
              WHERE reservation_id = ?id AND state = 'settled'
                AND ledger_applied_at IS NULL);

-- 3. Mark the ledger application done (same transaction as 2).
UPDATE quota_reservations
SET ledger_applied_at = ?now
WHERE reservation_id = ?id AND state = 'settled' AND ledger_applied_at IS NULL;

-- 4. Counter self-check; any drift blocks future claims for the day.
UPDATE quota_ledger
SET counter_mismatch = CASE
      WHEN used_schedule + used_retry + used_manual <> used
        OR reserved_schedule + reserved_retry + reserved_manual <> reserved THEN 1
      ELSE counter_mismatch END
WHERE provider = (SELECT provider  FROM quota_reservations WHERE reservation_id = ?id)
  AND quota_day = (SELECT quota_day FROM quota_reservations WHERE reservation_id = ?id);

-- 5. Release the lease only when no open reservation of this owner remains.
DELETE FROM pipeline_leases
WHERE lease_name = 'matches-sidecar-sync'
  AND owner_token = ?owner
  AND NOT EXISTS (SELECT 1 FROM quota_reservations
                  WHERE owner_token = ?owner AND state = 'reserved');

-- 6. Report the row so the endpoint can distinguish a replay (success) from
--    day_mismatch, lease_lost or a missing id without another query.
SELECT reservation_id, owner_token, lease_epoch, quota_day, state,
       consumed, ledger_applied_at, settlement_digest,
       (SELECT acquired_at FROM pipeline_leases
        WHERE lease_name = 'matches-sidecar-sync'
          AND owner_token = ?owner AND expires_at > ?now) AS live_epoch
FROM quota_reservations WHERE reservation_id = ?id;
```

Response mapping for settlement (from statement 6 and the affected-row counts of
statements 1–4, G-01):

| Observation | Answer |
| --- | --- |
| `state = 'settled'` and `ledger_applied_at` set, same live epoch, same `settlement_digest` | success; idempotent replay, counters applied once |
| settled row, same `runId`, different `settlement_digest` | `409 run_conflict`; nothing applied |
| row `quota_day` ≠ payload day | `409 day_mismatch`; nothing applied |
| `lease_epoch` ≠ `live_epoch` or `live_epoch` NULL | `409 lease_lost`; stays `reserved` |
| row missing | `404 reservation_not_found`; nothing applied |
| transition and ledger disagree (one updated, one did not) | `500`; the batch is not reported as success and no unit is booked |
| `state = 'reserved'` after the batch | `500` and inspect; never answer `2xx` |

A zero-row guarded `UPDATE` is **not** a rollback (G-01): `db.batch()` only
rolls back on error. The endpoint must therefore check the row counts of
statements 1–4 and refuse to install or report a success state when the
transition (`state = 'settled'`) and the ledger application
(`ledger_applied_at`) do not both exist for the same reservation.

**Settlement replay (one definition).** Ingest derives a digest of the canonical
payload and stores it on each settled envelope (`settlement_digest`, G-02), so
"same run" is checked by content as well as by `runId`. Under the **same live
lease epoch**, a repeat with the same digest returns the original success and
applies no counter twice; the same `runId` with another digest is
`409 run_conflict`. After the epoch changed (or the lease expired) the same
request is `lease_lost` and applies nothing. A `state = 'settled'` row without
`ledger_applied_at` is invalid and never counts as a successful settlement.

The digest is supplied by the caller, so matching it is necessary but **not
sufficient** (R-06): a replay must also reproduce the envelope recorded at
settlement — the same `consumed`, the same plan digest, reported items that are
the settled ordered prefix of the stored plan, and the recorded
`providerRemainingAfter` when one is asserted. Otherwise it is refused
(`consumed_mismatch` / `plan_mismatch` / `run_conflict`) and nothing is
re-applied. Ingest's own canonical computation of the digest is G-05.

**Atomicity.** Settlement statements are appended to the **same final batch**
as `fixture_sync_runs` and `competition_sync_state`. Since a `db.batch()` is one
transaction and one query against the D1 50-query limit, ledger and run
bookkeeping commit or roll back together. To keep them in one batch, the
chunker subtracts the number of trailing bookkeeping + settlement statements
from its 75-statement window, so the final batch always contains them together
(the exact count depends on the number of competitions and envelopes and is
computed, not hard-coded). Fixture rows in earlier chunks are **not** part of
that transaction — that is the existing 1A-5 behaviour and is not changed or
overstated here.

If the final batch fails, none of it is written and both reservations stay
`reserved`; the fixtures already written by earlier chunks remain, which is why
the run row records what actually happened rather than being assumed.

**Claim B denied.** The run still POSTs ingest with envelope A only; A is
settled `consumed = 1`, the lease is released, and every planned item is
reported `quota_denied`. The lease is not released by claim B's denial (§7.2
statement 5), so this settlement is possible.

**Cross-day settlement.** The settlement uses the reservation's own
`quota_day`; the payload must carry the same day or it is rejected
`day_mismatch`. A run that started before 00:00 UTC may therefore settle after
it while its 20 min lease is still valid, and the spend lands on the day it was
made. Once the lease expires, no settlement is possible: the units stay
`reserved` on the old day and are never credited to the new day.

`consumed` is the number of **attempted** provider calls (not successful ones):
a `429`, a `500`, a timeout and a `200`-with-`errors` all count 1. The provider
does not document partial charging and the conservative assumption is the safe
one (§14). `consumed > requested` is rejected by the CHECK constraint and by the
endpoint validator.

If the ingest POST fails (network, 5xx, 2 MB rejection), nothing is written and
the reservation stays `reserved`; there is no refund. This asymmetry is
intended: lost evidence costs freshness for the rest of the day, never
correctness.

### 7.4 No automatic recycling in 1A-6b (R-08)

1A-6b has **no** `abandoned` state, no expiry sweep, no gap-based release and no
lease-expiry refund. The only way `reserved` decreases is a legitimate
settlement carrying a consumed count (§7.3).

Consequences, accepted deliberately:

* A dead Worker, an evicted isolate, a lost ingest POST, an expired lease or a
  missing settlement leaves the envelope `reserved` until its `quota_day` ends.
  Lease expiry does not return the units.
* At 00:00 UTC the old row stays as an audit record. The new day starts a new
  row with `used = reserved = external_upper = 0`. The old `reserved` is never
  credited to the new day.
* A crashed double-season run can cost up to 39 units for the rest of that day.
  That is the price of never double-spending a unit.

Why not release: `/status` and headers expose **totals only**. A total lower
than `used + reserved` cannot prove that a particular envelope was unused — the
owner may still be spending it — and an aggregate release would let a stale or
partially observed counter return live units. Evidence-based recycling needs
per-envelope proof and is deferred to a separate review (1A-6d).

The three buckets are therefore never conflated:

| Bucket | Grows on | Shrinks on | Can block a run |
| --- | --- | --- | --- |
| `used` | settlement with `consumed` | never (same day) | yes |
| `reserved` | claim | settlement only | yes |
| `external_upper` | newer provider observation above our usage | newer provider observation below it | yes |

### 7.5 Reconciliation (R-01, R-03, R-09)

```
# /status: `requests.current` is the number of requests ALREADY USED.
provider_used      = requests.current
provider_limit     = requests.limit_day
provider_remaining = requests.limit_day - requests.current

# header: the value is REMAINING, so convert before storing.
provider_used      = limit_day - x-ratelimit-requests-remaining
provider_limit     = x-ratelimit-requests-limit

# conservative upper bound, NOT an exact attribution:
external_upper     = max(0, provider_used - used)
```

`external_upper` deliberately does **not** subtract `reserved`. If an envelope
is unsettled, its units may or may not have been spent; attributing the whole
observed surplus above `used` to "external" is the conservative direction,
because it can only block claims, never allow extra ones. It may double-count
unsettled units, and that is accepted: the ledger can under-estimate
availability by up to `reserved`, which costs freshness, never correctness. The
claim guard, the DB CHECK and the availability formula all use the same
expression so they can never disagree.

Rules:

1. **Observations are monotonic.** An observation is applied only when its
   `observed_at` is strictly newer than the stored value (fixed-width UTC
   ISO-8601, lexicographically comparable). A stale `/status` or a late header
   is discarded in full: it cannot update `provider_used`, `limit_total`,
   `external_upper` or `overcommitted` (I-9). The claim SQL enforces this with
   `observed_at IS NULL OR ?observationAt > observed_at`.
2. **No downward correction of `used`.** If `provider_used < used`, the provider
   charged fewer calls than assumed (for example, it may not charge errors). We
   do not rewrite `used`; the difference only affects availability through the
   minimum below. Every local number stays conservative.
3. **Availability is the minimum of both views**, so an optimistic ledger can
   never outrun the provider:

   ```
   available_ledger   = limit_total - used - reserved - external_upper - buffer
   available_provider = provider_remaining - buffer   (only if the observation is newer)
   available          = min(available_ledger, available_provider)
   ```

4. **Limit decrease** — an observed `limit_day` below the stored `limit_total`
   replaces it (provider is authoritative). Live reservations are **not**
   cancelled: they were granted under the old limit. If
   `used + reserved + external_upper > limit_total`, set `overcommitted = 1`,
   deny all new claims for that day, and surface `limit_reduced` in the run
   record. A limit increase is applied the same way and re-opens capacity.
5. **Day rollover** — a `provider_used` that *decreases* across a day boundary
   is evidence of a reset, not of spend returning. The new day gets a new row
   with `used = reserved = external_upper = 0`; the previous row is never
   credited and its `reserved` stays as an audit value.
6. **Header observations** update `provider_used`/`observed_at` only when they
   are newer. They never reduce `reserved` (there is no release in 1A-6b) and
   never override a newer `/status`.
7. **Missing headers** on a response are not an error: the request still counts
   1. Only a missing or unparsable `/status` on a day with no ledger row is
   fatal (§8).
8. **football-data** (`rate_only`) never gates a claim on a daily total and is
   **not claimed at all** in 1A-6b: there is no daily cap to protect, so a
   reservation would add a subrequest and a failure mode without preventing an
   outage. Its `X-RequestsAvailable` and `X-RequestCounter-Reset` feed the
   per-minute wait decision, and only the newer observation is recorded
   (`provider_used`, `observed_at`, `observation_source = 'header'`) for audit.
   `used` is not incremented for this provider.

**Guarantee scope (R-09).** The ledger controls only callers that obtain a
claim from this project. An external client using the same API key can still
spend the quota: `external_upper` detects it from the provider's total and
blocks our claims once no room remains, but it cannot stop that client, and a
provider firewall block remains possible. The guarantee is therefore: *this
project never spends more than its ledger grants, and stops when the newest
provider observation leaves no room* — not "the key can never exceed the daily
limit".

### 7.6 Per-minute pacing (global, G-03)

* Pacing is **global across rounds**, not per run: a new invocation must not
  reset the 7 s window, and the lease prevents two runs from overlapping.
* Keep the 7 s interval (≈8.57/min, one request in flight).
* A floor of 6 s (10/min) is the absolute minimum; never lower it to "catch
  up" after a failure.
* Before each request, read the last response's `X-RateLimit-Remaining`; if it
  is ≤ 2, wait until the next minute window instead of spending the last units.
* Before **every** `fetch()` check the lease deadline and the remaining
  subrequest budget (§11). A call that could outlive the lease, or exceed the
  50-subrequest cap, is not started.
* football-data: 6 calls in `Promise.all` is exactly the 6-connection ceiling
  and 6/10 of the minute cap; a single retry would exceed 10/min, so a failed
  football-data call is not retried inside the run. The football-data-only path
  (no API-Football key) keeps the same pacing and subrequest guard; it simply
  makes no claim and spends no API-Football unit.
* On `429`: stop the run, do not retry inside the run, settle what was spent,
  mark the remaining items `quota_rate_limited`.

### 7.7 Day boundary

A run fixes its `quota_day` at preflight and sends it with both claims. If the
clock reaches 00:00 UTC before claim B, the run stops, settles the catalog
envelope against the old day (the lease is still valid), marks the remaining
plan items `quota_day_boundary`, and does not claim or spend under the new day.

A settlement that arrives after 00:00 UTC is still applied to the reservation's
own day, provided the same lease epoch is still live (≤ 20 min after
acquisition). The payload day must equal the reservation day, or the settlement
is rejected `day_mismatch`. A run never mixes two days' budgets: the new day's
row starts at zero and is never debited or credited by an old-day envelope. A
replay of that settlement is still an old-day operation: it is idempotent while
the epoch is live, and `lease_lost` once the lease expired. If the lease
expired first, no settlement is possible and the old day keeps the units
`reserved` (§7.4).

---

## 8. Fail-closed matrix

| Condition | Detection | Behaviour | Run status | Competition state |
| --- | --- | --- | --- | --- |
| Missing API-Football key | `env.API_FOOTBALL_KEY` empty | Stop before any request (already implemented) | `failed` / `missing_secret` | unchanged |
| Ledger endpoint unreachable / 5xx / timeout | claim A not 2xx | **Zero provider HTTP calls** | `failed` / `quota_store_unavailable` | not attempted |
| Another instance holds a live lease | claim A returns `sync_in_progress` | **Zero provider HTTP calls**; no retry inside the run | `failed` / `sync_in_progress` | unchanged |
| This run's own lease already expired | claim returns `lease_expired` | **Zero provider HTTP calls**; the run must not retry with the same owner token | `failed` / `lease_expired` | unchanged |
| Daily limit unknown (API-Football, no same-day row) | `limit_total` NULL after claim A created the row | Refuse; release the lease | `failed` / `quota_unknown` | not attempted |
| Insufficient budget for the required plan | claim B `granted: false` | Catalog unit already spent; **zero fixture calls**; A settled | `failed` / `quota_denied` | `failed` + `quota_denied` |
| Catalog request fails | `/leagues` non-2xx or unparsable | Settle A with `consumed = 1`; no claim B; no fixtures | `failed` / `catalog_unavailable` | `failed` + `catalog_unavailable` |
| Observed limit dropped below committed usage | `overcommitted = 1` | Refuse new claims for the day; live reservations untouched | `failed` / `limit_reduced` | not attempted |
| Stale observation | `observed_at` not newer | Discard it entirely; continue on the stored state | unchanged | unchanged |
| Purpose cap reached (e.g. manual while schedule unused) | cap guard | Refuse that purpose only | `failed` / `cap_exceeded` | not attempted |
| `/status` fails but a same-day row exists | observation error | Proceed on the ledger, tag the run | `partial` (degraded) | normal |
| Provider `429` / per-minute limit | HTTP 429 or `errors.rateLimit` | Stop immediately; no in-run retry; settle what was spent | `partial` / `quota_rate_limited` | remaining `failed` + `quota_rate_limited` |
| Provider 200 + quota `errors` | `providerFailureClass` | Stop, reconcile, settle | `partial` / `quota_provider_exhausted` | remaining `failed` |
| Auth / plan error | `errors.token` / `errors.plan` | Stop; do not mark competitions as "missing" | `failed` / `provider_auth` | `failed` + `provider_auth` |
| Missing quota headers on a response | header lookup empty | Count the request as 1; do not infer remaining; continue | unchanged | unchanged |
| Lease expired or taken over before settlement | settlement finds no matching epoch | `409 lease_lost`; reservation stays `reserved` until day end | last known | unchanged |
| Worker evicted mid-run | no settlement arrives | Reservation stays `reserved`; **no automatic release** (§7.4) | last known | unchanged |
| `00:00 UTC` reached mid-run | clock check before each request | Stop; settle A on the old day; defer the rest | `partial` / `quota_day_boundary` | remaining not attempted |
| Ingest POST fails after spend | non-2xx | Nothing written; reservation stays `reserved` until day end | `failed` | not attempted |
| Counter self-check fails | `counter_mismatch = 1` | Refuse new claims for the day; report | `failed` / `quota_counter_mismatch` | not attempted |
| Settlement does not match the stored plan | `plan_digest`, prefix or `consumed` check | `409 plan_mismatch` / `consumed_mismatch`; nothing written; reservation stays `reserved` | `failed` / `quota_plan_mismatch` | unchanged |
| `quota` payload missing/empty while governance is enabled | schema check | `400 quota_required`; nothing written (G-02) | `failed` / `quota_required` | unchanged |
| Same `runId`, different payload digest | digest check | `409 run_conflict`; nothing written (G-02) | unchanged | unchanged |
| Purpose caps do not fit the limit | preflight sum of caps + buffer | Stop before any claim | `failed` / `cap_invalid` | not attempted |
| External client spends the same key | newer observation, `external_upper` | Our claims stop when no room remains; the other client is **not** controlled (I-10) | `failed` / `quota_denied` | unchanged |

A run may never end as `succeeded` if any required item was dropped for budget
reasons or was not requested (§10). "Zero provider HTTP calls" means no request
was sent at all; a free `/status` is one HTTP call and **zero billable
requests**, so the two phrases are used precisely.

---

## 9. Budget policy: 100/day is an assumption, not policy

### 9.1 Status of the number

`100 requests/day` is the **published Free plan allowance**. It is not a
verified measurement of this account: there is no authorized key, dashboard
reading or `/status` sample (audit §4.3.1, §8). It is used here as a scenario,
and stored as `limit_total`, so a different plan or allowance is an
observation/configuration change rather than a code change.

### 9.2 Per-provider policy (R-03, §2.2)

| Field | API-Football | football-data |
| --- | --- | --- |
| `enforcement` | `daily` | `rate_only` |
| Daily cap | `limit_day` from `/status` or header; required | none published for registered clients |
| Per-minute cap | 10 | 10 |
| Claim source | `limit_total`, safety buffer, per-purpose caps | none: no reservation and no `used` increment |
| Unknown limit | blocks claims (`quota_unknown`) | does not block; recorded and reported |
| Reset boundary | 00:00 UTC | rolling window (`X-RequestCounter-Reset`) |
| Drift handling | `external_upper` + availability minimum | per-minute wait only |

### 9.3 The illustrative split

A split of **schedule 60 / retry 20 / manual 10 / safety 10** is a plausible
policy for API-Football only. It is **not approved**, is not a code constant,
and is one row in the policy table. The design must behave correctly for any
values, including a 50/day or 7,500/day account.

Caps are resolved as a fraction of the **observed** limit, with absolute floors:

```
schedule_cap  = ceil(0.60 × limit_total)
retry_cap     = ceil(0.20 × limit_total)
manual_cap    = ceil(0.10 × limit_total)
safety_buffer = limit_total − schedule_cap − retry_cap − manual_cap   (≈ 10 %)
```

The 60/20/10/10 numbers in this document are the worked example that 1A-6b
tests use; they are not written into the schema or the code as policy.

### 9.4 Schedule-frequency comparison (API-Football, single-season)

Without a catalog cache (the 1A-6b state) each round costs **1 `/leagues` +
19 `/fixtures` = 20**. A daily catalog cache (1A-6c) changes the cost to
**19/round + 1/day**. Both columns are shown so the 1A-6b decision does not
depend on a 1A-6c optimisation.

| Rounds/day | Requests/round (no cache) | API-FB/day (no cache) | API-FB/day (catalog cached) | Share of 100 | Fits a 60 schedule cap? | Max staleness |
| --- | --- | --- | --- | --- | --- | --- |
| 6 | 20 | 120 | 115 | 120 % | No | 4 h |
| **4 (current)** | 20 | **80** | **77** | **80 %** | **No** | 6 h |
| 3 | 20 | 60 | 58 | 60 % | Yes, exactly at the cap (58 with cache) | 8 h |
| 2 | 20 | 40 | 39 | 40 % | Yes | 12 h |
| 4, tiered (≈10/round: 1 + 9) | 10 | 40 | 37 | 40 % | Yes | 6 h / 12 h |
| 4, tiered (≈15/round: 1 + 14) | 15 | 60 | 57 | 60 % | Yes, exactly at the cap (57 with cache) | 6 h / 12 h |

Findings:

1. **Every 4-round full-breadth schedule is incompatible with a 60-request
   schedule cap.** Without a cache it is 4 × 20 = 80; even with the 1A-6c daily
   cache it is 4 × 19 + 1 = 77.
2. A 3-round full-breadth schedule costs 60/day without a cache and 58/day with
   one. It fits, but consumes the entire illustrative schedule cap with no
   headroom inside the schedule purpose. Any additional scheduled retry must
   come from the retry cap, not from schedule.
3. A 2-round full-breadth schedule is the only full-breadth option with real
   headroom (40/day, 12 h staleness).
4. Tiering (priority competitions 4×/day, the rest 2×/day) fits 4 rounds/day and
   the cap, and is the only option that keeps current freshness for the
   competitions readers care about. A 15-items-per-round tier sits exactly at 60
   and therefore has the same no-headroom property as the 3-round option.
5. Caching `/leagues` saves 3 requests/day at 4 rounds (80 → 77). Its real value
   is removing the "catalog failed → 13 competitions misclassified" failure mode
   (M-27), not the quota saving. The cache itself is Phase 1A-6c, not 1A-6b
   (§13); the 1A-6b arithmetic above is the no-cache column.

### 9.5 Double-season reality

Under the double-season assumption (39/round):

| Schedule | API-FB/day | Verdict |
| --- | --- | --- |
| 4 rounds | 156 | Exceeds 100 with zero retry/manual headroom |
| 3 rounds | 117 | Exceeds 100 |
| 2 rounds | 78 | Fits 100, no retry and no manual headroom |
| 2 rounds + catalog cache | 77 | Fits, still no headroom |
| 4 rounds, tiered ≈10/round | 40 | Fits; breadth reduced during the boundary window |

During the season boundary the Free plan cannot support full-breadth 4-round
syncing. 1A-6b does **not** change the cron and does **not** shrink a claim
silently (Mode A only): it detects the boundary, the claim is denied, every
planned item is reported `quota_denied`, and the run is recorded as `failed`.
That is a correct fail-closed outcome and an explicit input to a later,
separate schedule/tiering decision (1A-6c). Pretending success, borrowing from
another purpose bucket, or abandoning the lease to "try again" are all
forbidden. A paid plan removes the constraint and changes only `limit_total`.

---

## 10. Required seasons, plan↔result mapping, and "not full success"

**R-05/R-07 — fix the plan, then prove the result matches it.** The required set
is computed once per run from the catalog and the 42-day window, **after** the
catalog envelope is spent and **before** any fixture unit is claimed:

```
requiredPlan = [ (leagueId, season) … ]      // every overlapping season, plan order
planItems    = canonical JSON of requiredPlan // stored on the reservation
planDigest   = hash(provider, quotaDay, planItems)
```

Both `plan_digest` and `plan_items` are stored with the fixtures reservation
(the CHECK enforces them), and both are echoed to ingest. The catalog envelope
has no plan: it is the 1-unit cost of learning the plan.

**Zero overlap is not the same as a missing season.** A candidate season is
excluded from the plan only when its catalog entry parses into a valid
`season.start`/`season.end` **and** that range is disjoint from the window. If a
competition has no parsable current season, the run reports
`catalog_incomplete` and that competition is `failed`; it is never silently
treated as "nothing to do". For a genuinely disjoint season the existing
1A-5 semantics are preserved — an empty plan is a legal empty success:

| Situation | In `requiredPlan`? | Claim/call | `competition_sync_state` | Run status |
| --- | --- | --- | --- | --- |
| Competition's season is disjoint from the window | no | none | `succeeded`, reason `no_required_seasons` (unchanged baseline: empty success advances the data timestamp) | unaffected |
| Every competition is disjoint (plan empty) | — | no claim B, no fixture call | as above per competition | `succeeded` / `no_required_seasons` |
| Season present but unparsable | unknown → run stops at plan time | none | `failed` / `catalog_incomplete` | `failed` |

The only change from 1A-5 is the extra "parsable" requirement: a malformed
season must not be mistaken for an out-of-season competition. Zero-overlap
items are **not** required items, so they can never make a run `partial`.

**Only Mode A ships in 1A-6b.** Claim B requests exactly `|requiredPlan|`.
There is no partial grant, no priority prefix and no reduced request:

| Mode | Behaviour |
| --- | --- |
| `A` (the only 1A-6b mode) | Claim B requests exactly `|requiredPlan|`. Denied → **zero** fixture calls; every plan item is `quota_denied`; the catalog envelope is still settled. |
| `B` (not implemented) | A priority-prefix claim with unrequested items reported as denied. Deferred to a separate review because it needs its own reduction policy, reporting and tests. |

**Plan↔result mapping is checked at settlement**, not trusted from the payload:

1. the payload's `planDigest` must equal the stored `plan_digest`, otherwise
   `409 plan_mismatch` and nothing is applied;
2. every reported item must exist in `plan_items` (same league **and** season);
   a reported item outside the plan is `plan_mismatch`;
3. the reported items must be an ordered **prefix** of `plan_items` — the loop
   is sequential and stops, so a gap in the middle proves a lost result;
4. `consumed` must equal the number of reported attempted items, otherwise
   `consumed_mismatch`;
5. any plan item not reported is recorded as `not_attempted` and forbids a
   `succeeded` run status.

Mapping to the existing tables (no schema change needed for reporting):

| Run outcome for the competition | `last_attempt_status` | `last_error_summary` | `last_succeeded_at` |
| --- | --- | --- | --- |
| Every planned season answered | `succeeded` | `NULL` | advances |
| Some seasons answered, others quota-denied / 429 / not attempted | `partial` | `quota_denied:<league>:<season>` (or the provider class) | unchanged |
| No season attempted because the budget was gone | `failed` | `quota_denied` | unchanged |
| Season exists but does not overlap the window | `succeeded` | `no_required_seasons` | advances (existing empty-success rule) |
| Catalog incomplete for the competition | `failed` | `catalog_incomplete` | unchanged |
| Provider unreachable / auth | `failed` | provider class | unchanged |

`fixture_sync_runs.status` follows the same rule: any planned item not
attempted or not reported makes the run `partial` or `failed`, never
`succeeded`. The settlement stores the plan-vs-result difference so the run
record can show exactly which leagues/seasons were dropped and why.

**Caps exist for every path, not just the cron.** A claim must name exactly one
purpose, and the same SQL guard that checks the daily total checks that
purpose's cap in the same statement — so a cap cannot be raced:

| Path | Purpose bucket | Cap (illustrative, §9.3) |
| --- | --- | --- |
| Scheduled cron round (≤ 4/day) | `schedule` | 60 |
| Operator/automatic retry of a failed round (≤ 1/day) | `retry` | 20 |
| Manual one-competition run | `manual` | 10 |
| Catalog envelope (`/leagues`) | `schedule`/`manual` (its own run) | 1 per run, counted in that bucket |
| football-data calls | — | no daily cap (`rate_only`); paced at ≤ 10/min |
| `/status` | — | quota-free, not claimed |

Caps are part of the policy, not of a caller's goodwill: `cap_schedule +
cap_retry + cap_manual + buffer ≤ limit_total − external reserve` must hold at
preflight, otherwise the run fails closed with `cap_invalid` before any claim.
There is no path in 1A-6b that spends without a claim and a bucket.

---

## 11. Platform-limit accounting (R-04)

### 11.1 Subrequests per path

Symbols: `S` = `/status` (0 or 1, counted if attempted), `C` = claim calls
(2: catalog phase + fixtures phase), `L` = `/leagues` (1 in 1A-6b; 0 only with
the 1A-6c daily cache), `F` = **fixtures only** (19 single-season, 38
double-season), `D` = football-data (6 or 0), `I` = ingest (1). The catalog is
`L`, not part of `F`; an earlier draft double-counted it.

| Path | S | C | L | F | D | I | Total | Margin to 50 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Double-season, with `/status` | 1 | 2 | 1 | 38 | 6 | 1 | **49** | 1 |
| Double-season, no `/status` | 0 | 2 | 1 | 38 | 6 | 1 | **48** | 2 |
| Single-season, with `/status` | 1 | 2 | 1 | 19 | 6 | 1 | **30** | 20 |
| Single-season, no `/status` | 0 | 2 | 1 | 19 | 6 | 1 | **29** | 21 |
| Claim A denied (no lease, no provider call) | 0–1 | 1 | 0 | 0 | 0 | 0 | **1–2** | 48–49 |
| Claim B denied after the catalog | 0–1 | 2 | 1 | 0 | 0 | 1 | **4–5** | 45–46 |
| `/leagues` fails after claim A | 0–1 | 1 | 1 | 0 | 0 | 1 | **3–4** | 46–47 |
| Lease held by another instance | 0 | 1 | 0 | 0 | 0 | 0 | **1** | 49 |
| `429` mid-run (no football-data, no retry) | 0–1 | 2 | 1 | ≤38 | 0 | 1 | **≤ 43** | ≥ 7 |
| Ingest fails after a full run | 0–1 | 2 | 1 | 38 | 6 | 1 | **48–49** | 1–2 |
| Settlement retried by a later invocation | 0–1 | 0 | 0 | 0 | 0 | 1 | **1–2** | 48–49 |
| Retry run, same day (double-season) | 0–1 | 2 | 1 | 38 | 6 | 1 | **48–49** | 1–2 |
| Manual, one competition / one season | 0–1 | 2 | 1 | 1 | 0 | 1 | **5–6** | 44–45 |
| football-data only (API-FB key absent) | 0 | 0 | 0 | 0 | 6 | 1 | **7** | 43 |
| Reconcile only (folded into claim A) | 0–1 | 1 | 0 | 0 | 0 | 0 | **1–2** | 48–49 |

Notes:

* The claim endpoint's own D1 access is a subrequest of the **Sites Worker**
  invocation, not of the sidecar, so it does not consume the sidecar's 50.
* `D` (football-data) is not preceded by a claim: that provider is audit-only
  in 1A-6b (§7.5 rule 8), so `C` counts the two API-Football envelopes only.
* Settlement is never a separate call — it is the existing ingest POST.
* A failed `fetch()` still counts as a subrequest because it was attempted;
  `S = 0` means skipped, not failed.
* Reconciliation is statements inside the next claim batch (§7.5), so it adds
  no subrequest. 1A-6b has no release or expiry sweep to account for (§7.4).
* Every 1A-6b run is "cold" in the catalog sense: without the 1A-6c cache,
  `/leagues` is fetched every round. A persisted catalog would remove both `L`
  and the catalog claim (`C` 2 → 1): 28 single-season, 47 double-season. That
  saving is a 1A-6c benefit, not a requirement for fitting 50.

The implementation must enforce this rather than trust the table: a
`SubrequestBudget` guard counts every `fetch()`. Before claim A it requires
`used + 1 (claim A) + 1 (/leagues) + 1 (claim B) + 1 (ingest) + maxFixtures +
maxFootballData ≤ 50` using the **upper bound** of the plan; if that fails, the
run stops before claiming and reports `subrequest_budget_exhausted`. After the
catalog, it re-checks with the exact plan before claim B. Optional calls
(`/status`, football-data) are refused unless `used + 1 + requiredTail ≤ 50`,
where `requiredTail` is the ingest POST plus every remaining planned request.
The guard covers **every** outbound call on **every** path — cron, retry,
manual, catalog, football-data-only and any future path — because it is checked
at the single `fetch()` wrapper rather than per branch, together with the lease
deadline (G-03).

Cross-day settlement adds no subrequest and no query: it is the same ingest
POST, and each envelope is applied to its own `quota_day` inside that one
batch (§7.3, §7.7). Claim A, claim B and ingest are three separate Worker
invocations, so each gets its own 50 D1 queries even when they straddle
00:00 UTC.

### 11.2 Other limits

| Limit | Value | Worst case here | Note |
| --- | --- | --- | --- |
| CPU per invocation (Free) | 10 ms | likely exceeded | unmeasured; blocks the Free plan independently of quota (§14 U-05) |
| CPU per Cron Trigger (Paid, 6 h interval) | default 15 min | ~seconds | 6 h ≥ 1 h, so the higher default applies |
| Cron wall time | 15 min | 259 s pacing + network | ~3.5× |
| Simultaneous connections | 6 | football-data `Promise.all` of 6 | adding one call would queue, not fail |
| D1 queries per invocation | 50 | claim = 1 batch per request (2 requests per run); ingest = ⌈statements/75⌉ batches | each request has its own 50-query allowance; unchanged from 1A-5 |
| D1 rows written/day | 100 k | < 100 | ~1000× |
| Cron triggers per account (Free) | 5 | 1 | headroom for one more schedule |
| `waitUntil()` extension | 30 s | 259 s run | see U-06 |

---

## 12. Test matrix (offline; no provider key)

Mocked `fetch`, fake clock, `node:sqlite` with the same schema.

### Claim, idempotency, ownership (R-02)

| ID | Scenario | Expected |
| --- | --- | --- |
| Q-01 | Claim 20 with exactly 20 available | granted; `reserved = 20` |
| Q-02 | Claim 21 with 20 available | denied; `reserved` unchanged; 0 provider calls |
| Q-03 | Two claims of 20 against 30 available, interleaved | exactly one granted |
| Q-04 | Replay the same claim (same id, same inputs) | same grant; `reserved` debited once |
| Q-05 | Same id, different `requested` | `409 reservation_conflict`; no debit |
| Q-06 | Same id, different `purpose` / `provider`; claim for a past/future `quota_day` | `409`; no debit. A non-current UTC day is a `quota_day_boundary` stop with no row (R-01) |
| Q-07 | Same id, different `ownerToken` | `409`; no debit; no settlement possible |
| Q-08 | Lost response, caller retries with the same id | same grant; one debit |
| Q-09 | Caller retries with a **new** id after a lost response | second grant if budget allows (documented caller rule: never mint a new id on retry) |
| Q-10 | Denied claim retried after budget frees up through a valid higher limit | re-evaluated and may grant (denials are not persisted) |
| Q-11 | Claim while another owner holds the lease | `sync_in_progress`; 0 provider calls |
| Q-12 | Claim denied after the lease was taken | lease released in the same batch **unless** the owner still has an open envelope: a denied claim B keeps it while the catalog envelope is open (R-05/R-07), and an unpaired fixtures claim releases it |

### Settlement and the no-release rule (R-02, R-03, R-07, R-08)

| ID | Scenario | Expected |
| --- | --- | --- |
| Q-13 | Settle with `consumed < requested` | `used += consumed`, `reserved -= requested`, `unused_returned += diff` |
| Q-14 | Settle twice with the same payload under a live lease | second is a no-op; no double debit |
| Q-15 | Settle with `consumed > requested` | rejected by validation and CHECK; nothing applied |
| Q-16 | Settle with a different owner token | rejected; reservation unchanged |
| Q-17 | Payload `quotaDay` differs from the reservation's day | rejected (`day_mismatch`); nothing applied |
| Q-18 | Settlement never arrives | stays `reserved` until its own day ends; never credited to the next day |
| Q-19 | Lease expires, no settlement, provider shows a large surplus | **no** release; `reserved` unchanged (R-08) |
| Q-20 | Owner crashes mid-run, next run starts | old envelope unsettleable (different epoch); still `reserved` |
| Q-21 | `00:00 UTC` passes with an open reservation | old day keeps `reserved`; new day starts at zero; no transfer |
| Q-22 | Reconcile runs repeatedly on a dead reservation | idempotent; `reserved` never changes without a settlement |
| Q-23 | Purpose counters after settle | `used_*` sum = `used`, `reserved_*` sum = `reserved` |

### Reconciliation and limit changes (R-01, R-03)

| ID | Scenario | Expected |
| --- | --- | --- |
| Q-24 | `/status` `limit_day=100, current=12` | `provider_used=12`, `remaining=88` (not 12) |
| Q-25 | Header `x-ratelimit-requests-remaining=40` | `provider_used = limit − 40` |
| Q-26 | Provider used > our `used + reserved` | `external_upper = provider_used − used` (≥ `reserved`); no release; claims blocked when no room |
| Q-27 | Provider used < our `used` | `used` unchanged; availability from the min view |
| Q-28 | Availability: ledger 25, provider 10 | effective 10 |
| Q-29 | Limit drops from 100 to 80 with 90 committed | `limit_total=80`, `overcommitted=1`, new claims denied, live reservations untouched |
| Q-30 | Limit rises from 100 to 150 | capacity re-opens; no historical rewrite |
| Q-31 | Header/flags a day rollover (used decreases) | new day row; previous day not credited |
| Q-32 | Stale observation (older `observed_at`) | discarded in full; `provider_used`, `limit_total`, `external_upper`, `overcommitted` all unchanged |
| Q-33 | Observation whose `observed_at` belongs to another UTC day than the row it is attributed to | rejected (`day_mismatch`); never gates or re-opens either day (R-04) |
| Q-34 | `counter_mismatch` injected | claims denied with `quota_counter_mismatch` |

### Ordering, bootstrap, budget (R-04, R-05)

| ID | Scenario | Expected |
| --- | --- | --- |
| Q-35 | First run ever: no ledger row | claim A creates the day row, then grants 1 unit; `/leagues`, then the exact plan, then claim B |
| Q-36 | `/status` unreachable, no same-day row | claim A denied `quota_unknown`; 0 provider calls; no lasting lease |
| Q-37 | `/status` unreachable, same-day row present | proceeds on the ledger, run tagged `quota_observation_degraded` |
| Q-38 | Catalog succeeds, claim B denied (mode A) | 0 fixture calls; catalog envelope settled `consumed = 1`; all items `quota_denied` |
| Q-39 | Double-season plan with 20 remaining | mode A: claim B denied, no fixture calls, all items `quota_denied` |
| Q-40 | Mode B is requested in 1A-6b | rejected as not implemented; only Mode A behaviour exists |
| Q-41 | Plan digest and items recorded before any claim B | digest/items equal the full required set and are unchanged by any later outcome |
| Q-42 | Subrequest guard with 2 left and 3 required | `subrequest_budget_exhausted`; no overflow |
| Q-43 | 7 s pacing over 38 requests | ≤ 10 requests in any 60 s window |
| Q-44 | Per-minute header ≤ 2 before a request | waits for the window instead of spending |
| Q-51 | Both envelopes settled in one ingest | `used` grows by both consumed counts once; `reserved` cleared for both |
| Q-52 | Claim B replayed after settlement | `409 reservation_closed`; no re-debit |
| Q-53 | Same owner claims `fixtures` twice with different counts | `409`; unique `(owner_token, phase)` prevents the second envelope |
| Q-54 | Claim retried without an explicit id | server derives the same deterministic id and returns the original grant |

### Lease fencing, plan mapping, caps and guarantees (R-06–R-09)

| ID | Scenario | Expected |
| --- | --- | --- |
| Q-55 | `/status` with `limit_day = 100`, `current = 12` | `provider_used = 12`, `remaining = 88`; no expression computes `limit − current` as "used" |
| Q-56 | Header `remaining = 40`, `limit = 100` | `provider_used = 60`; `external_upper = max(0, 60 − used)` |
| Q-57 | Owner A's lease expires, B takes over, B's lease then expires, A tries its second phase | denied `lease_lost`; A's stale envelope keeps the old epoch and stays unsettleable (R-02) |
| Q-58 | New owner takes over; old reservation is settled by the old owner | `409 lease_lost`; nothing applied; reservation stays `reserved` |
| Q-59 | Claim B denied after claim A granted | A still settles `consumed = 1`; lease not released by the denial; B's units never debited |
| Q-60 | Settlement replayed while the lease is still valid, same epoch, `runId`, digest **and recorded envelope** (`consumed`, plan digest, reported prefix, provider remainder) | idempotent no-op; `ledger_applied_at` set once; a different `runId` with the same digest is `run_conflict`, and a changed envelope under the same key is refused (R-03/R-06) |
| Q-61 | Settlement replayed after the lease expired | `409 lease_lost`; no second application; row stays `settled` with its original `consumed` |
| Q-62 | Payload reports an item not in `plan_items` | `409 plan_mismatch`; no settlement |
| Q-63 | Payload reports a non-prefix subset (gap in the middle) | `409 plan_mismatch`; no settlement |
| Q-64 | `consumed` differs from the number of reported items | `409 consumed_mismatch`; no settlement |
| Q-65 | Catalog has a valid season disjoint from the window | excluded from the plan; competition `succeeded` / `no_required_seasons`; no fixture request |
| Q-66 | Catalog has no parsable season for a competition | `failed` / `catalog_incomplete`; never treated as zero overlap |
| Q-67 | Plan is empty for every competition | no claim B, no fixture call, run `succeeded` / `no_required_seasons` |
| Q-68 | Manual run while `cap_manual` is exhausted but `cap_schedule` is not | denied `cap_exceeded`; no borrowing between buckets |
| Q-69 | Caps configured so `cap_schedule + cap_retry + cap_manual + buffer > limit_total` | `cap_invalid` at preflight; zero provider calls |
| Q-70 | External client spends the key; latest observation leaves no room | our claim denied; the client is not blocked; run reports `quota_denied` |
| Q-71 | External client spends, then stops; a newer observation shows room again | capacity re-opens on the newer observation only |
| Q-72 | Observation arrives with an older `observed_at` than the stored one | discarded; no field changes, including `overcommitted` |
| Q-73 | Lease expiry with an open reservation, `/status` shows unused budget | no refund; `reserved` unchanged; next day starts clean |
| Q-74 | Settlement for day D arrives after 00:00 UTC on D+1 while the lease is still valid | accepted on day D; day D+1's row untouched |

### Provider split and reporting

| ID | Scenario | Expected |
| --- | --- | --- |
| Q-45 | football-data run | no claim is attempted (`rate_only`, audit-only); per-minute pacing enforced |
| Q-46 | API-Football with `limit_total = NULL` | blocked (`quota_unknown`) |
| Q-47 | football-data 7 calls in one minute | 7th waits; never exceeds 10 |
| Q-48 | Any required item not attempted | `competition_sync_state` not `succeeded`, `last_succeeded_at` unchanged |
| Q-49 | Run with a denied item | `fixture_sync_runs.status ≠ 'succeeded'` |
| Q-50 | `429` mid-run | remaining items `quota_rate_limited`; no retry inside the run |

Assertions target state, not log strings: ledger rows, reservation states,
provider-call counts, `competition_sync_state` and `fixture_sync_runs.status`.

---

## 13. Phase 1A-6b implementation plan

1A-6b is limited to **ledger, reservation, settlement and safety controls**.
Catalog caching and general monitoring are 1A-6c.

1. **Schema** — additive `drizzle/0005_match_quota_ledger.sql` (provisional;
   `0004` stays reserved for the Codex historical snapshot) + Drizzle
   definitions + journal/snapshot. Verify "fresh database" and "0000–0004
   upgrade" against an isolated local database. No remote migration.
2. **Ledger module** — `lib/matches/quota.server.ts`: claim (both phases),
   settle, reconcile, policy resolution, deterministic reservation ids,
   plan↔result validation, counter self-check. Unit tests Q-01–Q-34 and
   Q-55–Q-74 against `node:sqlite`. **No** release, expiry sweep or GC in
   1A-6b (§7.4).
3. **Claim endpoint** — `POST /api/internal/matches-sidecar/quota/claim`,
   reusing `isAuthorizedMatchSidecar`; strict body validation (`phase`,
   `consumed ≤ requested`); lease + observation + guard + debit in one batch;
   unique `(owner_token, phase)`; never echoes account fields.
4. **Ingest settlement** — extend `parseMatchSyncPayload` with a `quota`
   **array** (one entry per envelope). Once governance is enabled the array is
   mandatory (`quota_required`); an absent/empty array is a rejected payload,
   never a silent ungoverned ingest (G-02). Ingest itself is idempotent over
   the whole payload by stable `runId` + canonical digest: same digest replays
   the original summary, same `runId` with another digest is `run_conflict`.
   Settle each envelope exactly once inside `ingestMatchSync`; validate
   `planDigest`, `plan_items` prefix and `consumed`; link
   `quota_reservations.run_id`; reject `day_mismatch`; enforce the live lease
   epoch (§7.3).
5. **Sidecar preflight and ordering** — `/status` policy (used, not remaining),
   owner token, claim A, `/leagues`, plan digest + items, claim B, envelope
   accounting, boundary check, subrequest guard. Mode A only.
6. **Error classes** — `quota_denied`, `quota_unknown`, `quota_store_unavailable`,
   `quota_rate_limited`, `quota_provider_exhausted`, `quota_day_boundary`,
   `quota_counter_mismatch`, `limit_reduced`, `cap_exceeded`, `cap_invalid`,
   `sync_in_progress`, `lease_lost`, `lease_expired`, `subrequest_budget_exhausted`,
   `catalog_unavailable`, `catalog_incomplete`, `no_required_seasons`,
   `plan_mismatch`, `consumed_mismatch`, `day_mismatch`, `quota_required`,
   `run_conflict`, `reservation_conflict`, `reservation_closed`,
   `phase_mismatch`, `observation_invalid`;
   map per §8 and §10.
7. **Policy configuration** — per-provider `enforcement`, fractional caps with
   the 60/20/10/10 example in tests only, and the preflight check that the caps
   plus buffer still fit `limit_total`.
8. **Tests and validation** — Q-01–Q-74 plus explicit G-01–G-03 checks
   (zero-row guarded `UPDATE`, replay with a changed epoch, replay with a
   changed digest, missing `quota`, football-data-only pacing, lease-deadline
   guard), and the review-round checks for the whole-set settlement assertion,
   the A→B→B→A takeover, invalid/wrong-day observations, the unpaired-claim
   lease release, and replay envelope verification; existing behaviour suites,
   `check-local`, `tsc --noEmit`, defect list. A green mock run is not
   production acceptance.

1A-6c (separate): `/leagues` daily cache, drift dashboards, retention for
`quota_reservations`, and any schedule/tiering change.

Explicitly **not** in 1A-6b: Durable Objects, KV, Queues, paid-plan decisions,
cron changes, remote migration, deployment, provider calls.

---

## 14. Open questions and unverified assumptions

| # | Question | Why it matters | How to settle |
| --- | --- | --- | --- |
| U-01 | Is the account on Free with 100/day? | Every absolute policy number depends on it | `/status` with an authorized key |
| U-02 | Does a 4xx/5xx/timeout consume a daily request? | `consumed` may over-count | Compare `/status.requests.current` before/after a deliberate failure, authorized stage |
| U-03 | Do `/status.requests.current` and the headers share one counter and one reset instant? | Reconciliation correctness | Same probe around a known boundary |
| U-04 | Is the daily quota shared across API-SPORTS sport surfaces on the same key? | Another sport could consume the budget | Provider confirmation; the ledger is per-key either way |
| U-05 | Is the sidecar CPU-bound on the Free plan (10 ms)? | The run may already be unable to complete | Workers Logs / `wrangler tail` on a non-production account |
| U-06 | Does `ctx.waitUntil` inside `scheduled()` get the 15 min cron wall time or the 30 s post-response extension? | 259 s runs may be cut short | Runtime measurement; if 30 s applies, split the run |
| U-07 | How often do two seasons really overlap for all 19 league IDs? | 156/day is an assumption | Real catalog response, authorized stage |
| U-08 | Does football-data ever publish or enforce a daily cap for registered clients? | Determines whether `rate_only` stays correct | Provider documentation + `X-RequestsAvailable` sampling |
| U-09 | Does the provider charge a request whose response is a 429? | `consumed` accounting at the boundary | `/status` delta around a deliberate 429 |
| U-12 | Does the deployed D1 SQLite accept `UPDATE … FROM` and `INSERT … SELECT` with the guards used here? | Claim and settlement SQL correctness | Local `node:sqlite` + a D1 staging query; documented `NOT EXISTS` fallback |

Confirmed during this review, no longer open:

* **D1 `db.batch()`** runs as a single transaction, preserves statement order,
  and returns one result per statement, so reading the last statement's
  `RETURNING` is well-defined; the whole batch counts as one query against the
  50-query limit. The design still avoids depending on cross-statement
  `RETURNING` values and passes values explicitly.
* **Cron wall time** is 15 min on both plans for the configured schedule, and
  the 6-hourly cron is above the 1-hour threshold for the higher Paid CPU
  default; the 259 s paced run fits.
* **Subrequest counting** counts a failed `fetch()` as one subrequest and
  redirects add subrequests for each hop; the design follows no redirects, so
  the 49/50 worst case stands.
* **`/status` is quota-free**, so the preflight probe is an HTTP call with zero
  billable requests.

Residual uncertainty in that area is only whether the *deployed* D1 build
matches the documented SQL surface (U-12), not the semantics above.

Until U-01, U-02 and U-05 are settled, the numbers in §9 and §11 are scenarios;
the mechanisms (lease, guarded claim, shared ledger, fail-closed, reconcile) do
not depend on them.

---

## 15. Sources

API-Football (checked 2026-12-12):

* Authentication, response headers, `/status` is quota-free — <https://www.api-football.com/documentation-v3#section/Authentication>
* Rate-limit mechanics, per-minute limits, firewall-block policy — <https://api-football.com/news/post/how-ratelimit-works>
* Daily quota reset at 00:00 UTC, unused requests lost, no overage on dashboard subscriptions — <https://www.api-football.com/terms>
* Free plan 100/day and reset statement — <https://api-sports.io/sports/football>, <https://api-football.com/pricing>
* Quota-usage guidance (read headers, cache, back off) — <https://api-football.com/news/post/how-to-optimize-api-sports-calls-and-quota-usage>

football-data.org (checked 2026-12-12):

* Request throttling (10/min free, 30/min standard, 60/min above; no daily cap for registered clients) — <https://docs.football-data.org/general/v4/policies.html>
* Response headers `X-RequestsAvailable`, `X-RequestCounter-Reset` — <https://docs.football-data.org/general/v4/lookup_tables.html>
* Quickstart / v4 resources — <https://www.football-data.org/documentation/quickstart>

Cloudflare (checked 2026-12-12):

* D1 limits (500 MB/db, 5 GB/account, 50 queries per invocation, single-threaded, 6 connections) — <https://developers.cloudflare.com/d1/platform/limits/>
* D1 transactions and the guarded-`UPDATE` pattern — <https://developers.cloudflare.com/d1/sql-api/sql-statements/>, <https://developers.cloudflare.com/d1/best-practices/query-d1/>
* D1 pricing (5 M rows read/day, 100 k rows written/day) — <https://developers.cloudflare.com/d1/platform/pricing/>
* Durable Objects limits (Free: SQLite only, 5 GB, 100 classes) — <https://developers.cloudflare.com/durable-objects/platform/limits/>
* Durable Objects pricing (100 k requests/day, 100 k rows written/day) — <https://developers.cloudflare.com/durable-objects/platform/pricing/>
* Durable Objects alarms (at-least-once, 6 retries, 15 min) — <https://developers.cloudflare.com/durable-objects/api/alarms/>
* Workers limits (50 subrequests, 10 ms CPU, 100 k req/day, cron 15 min wall, cron CPU defaults, 5 triggers on Free, 6 connections) — <https://developers.cloudflare.com/workers/platform/limits/>
* KV consistency ("not ideal … atomic operations", up to 60 s) — <https://developers.cloudflare.com/kv/concepts/how-kv-works/>
* KV limits (1,000 writes/day, 1 write/s/key) — <https://developers.cloudflare.com/kv/platform/limits/>

Project documents:

* [`matches-audit.md`](./matches-audit.md) — M-09–M-11, M-24–M-29, §4.3.1, §7.2
* [`matches-per-competition-sync-proposal.md`](./matches-per-competition-sync-proposal.md) — success/partial/failed semantics
* `db/schema.ts:314-319` — `pipeline_leases` reused for the run lease
* `lib/matches/ingest.server.ts:55-59` — 75-statement batch chunking
