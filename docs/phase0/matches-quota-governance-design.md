# Matches quota governance — design (Phase 1A-6a)

Status: **design only**. No product code, schema, migration, deployment
configuration or provider call is changed by this document. Implementation is
Phase 1A-6b and requires a separate review.

Audit reference: [`matches-audit.md`](./matches-audit.md) M-09, M-10, M-11,
M-24–M-29, and the Phase 1 budget criteria in §7.2.A.3.

Branch: `feature/matches-p1a6a-design`, based on
`origin/development` @ `d400ef827257f5ecbba69e19081be2abaff5ac2d`.

| Revision | Change |
| --- | --- |
| v1 | Initial design (D1 + Sites Worker + run envelope). |
| v2 | R-01 `/status` formula; R-02 reservation idempotency, replay, lost response, conflicting parameters, cross-instance use; R-03 used / reserved / external separation, no aggregate-only release, purpose-counter reconciliation, limit decrease; R-04 two-phase claim (catalog then exact plan) and bootstrap, subrequest recount for every path; R-05 cross-instance lease, global pacing, fixed required-season set before any reduction. §9/§11 arithmetic and cron limits corrected; API-Football and football-data policies separated; test matrix extended. |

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
                      │                        │ provider_used = limit_day − current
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
              planDigest   = hash(provider, day, requiredPlan)
                      ▼
              POST /quota/claim  { phase: 'fixtures', requested: |requiredPlan|,
                                   planDigest, same ownerToken, observation? }
                      │  ← granted (exact set) | denied
                      │     mode A: zero fixture calls, everything quota_denied
                      │     mode B: claim the priority prefix only, report the rest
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
                   → each envelope settled exactly once in the same request
                   → on failure both stay reserved; next preflight reconciles
                     them (§7.5)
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
| I-2 | A claim is released only by an explicit settlement carrying a consumed count, or by an evidence-based release of an **expired, owner-dead** reservation (§7.4). Never by a timeout, restart or crash alone. |
| I-3 | `used + reserved + external_used ≤ limit_total − safety_buffer` holds for every committed state in which `limit_total` is known, except when `overcommitted = 1` (a limit decrease or external spend has already broken it); in that state all new claims are denied. |
| I-4 | A ledger day is append-only after it closes; only the same day may be corrected, and only through the rules in §7.5. |
| I-5 | Any doubt — missing secret, unreachable ledger, unknown limit (daily-enforced provider), unparsable provider answer — stops the run before the first provider call. |
| I-6 | Every settlement and every ledger mutation is idempotent under replay; the same reservation can move `reserved → used` at most once. |
| I-7 | The required-season set is computed and hashed **before** any budget reduction; anything not requested is reported as not attempted. |

Because of I-2, the ledger can only ever be **over-conservative**: a lost
settlement costs budget until reconciliation, and can never cause a second
spend of the same unit.

---

## 6. Data model (proposed; not applied)

Additive migration `drizzle/0004_match_quota_ledger.sql`, local verification
only. No existing table or applied migration is modified.

### 6.1 Ledger

```sql
CREATE TABLE `quota_ledger` (
  `provider`            text    NOT NULL,          -- 'api_football' | 'football_data'
  `quota_day`           text    NOT NULL,          -- 'YYYY-MM-DD' in UTC
  `enforcement`         text    NOT NULL,          -- 'daily' | 'rate_only'
  `limit_total`         integer,                   -- NULL only when enforcement = 'rate_only'
  `used`                integer NOT NULL DEFAULT 0,   -- confirmed ours
  `reserved`            integer NOT NULL DEFAULT 0,   -- ours, unsettled (may still be spent)
  `external_used`       integer NOT NULL DEFAULT 0,   -- inferred: not ours
  `released`            integer NOT NULL DEFAULT 0,   -- audit only, already removed from `reserved`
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
  CHECK (`used` >= 0 AND `reserved` >= 0 AND `external_used` >= 0 AND `released` >= 0),
  -- The limit check is skipped while `overcommitted = 1`: an external client or a
  -- limit decrease can leave committed usage above the limit, and that state must
  -- be representable (it blocks new claims) instead of raising a constraint error.
  CHECK (`overcommitted` = 1 OR `limit_total` IS NULL
         OR `used` + `reserved` + `external_used` <= `limit_total`),
  CHECK (`used_schedule` + `used_retry` + `used_manual` = `used`),
  CHECK (`reserved_schedule` + `reserved_retry` + `reserved_manual` = `reserved`),
  CHECK (`enforcement` IN ('daily','rate_only')),
  CHECK (`enforcement` = 'rate_only' OR `limit_total` IS NOT NULL OR `used` + `reserved` + `external_used` = 0)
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
  `requested`                integer NOT NULL CHECK (`requested` > 0),
  `request_digest`           text NOT NULL,          -- idempotency key over all claim inputs
  `plan_digest`              text,                   -- required for phase = 'fixtures'
  `consumed`                 integer CHECK (`consumed` IS NULL OR `consumed` BETWEEN 0 AND `requested`),
  `provider_remaining_after` integer,
  `state`                    text NOT NULL CHECK (`state` IN ('reserved','settled','abandoned')),
  `debited`                  integer NOT NULL DEFAULT 0,   -- ledger debit applied
  `ledger_applied_at`        text,                          -- settlement applied to the ledger
  `run_id`                   text,
  `created_at`               text NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `expires_at`               text NOT NULL,
  `settled_at`               text,
  `released_at`              text,
  FOREIGN KEY (`provider`, `quota_day`) REFERENCES `quota_ledger`(`provider`, `quota_day`),
  CHECK (`phase` = 'catalog' OR `plan_digest` IS NOT NULL)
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
| `reserved` | Units claimed by an open envelope; the run may still spend them | "wasted" or "free to reuse" |
| `external_used` | `max(0, provider_used − used − reserved)`; spend observed at the provider that is not attributable to us | "our spend" |
| `released` | Envelopes that were proven unused and returned to the pool | Part of `reserved` |
| `enforcement` | `daily` for API-Football, `rate_only` for football-data | A per-provider constant in code |
| `overcommitted` | Observed limit dropped below what is already committed; blocks new claims | A reason to cancel live reservations |

Rows: ≈ 4 scheduled reservations + a few manual per day, well under the 100 k
rows written/day and 5 M rows read/day FREE limits. The ingest path already
chunks at 75 statements per `db.batch()` (`lib/matches/ingest.server.ts:55-59`).

---

## 7. Atomic reservation, settlement and reconciliation

### 7.1 Cross-instance lease (R-05)

A Cron Trigger has no mutex, and a manual run can start while a scheduled run
is in flight. The lease is acquired **inside the same transaction as the
reservation**, so no extra subrequest is needed and no instance can reach the
provider without holding it.

Reuse the existing `pipeline_leases` table (`db/schema.ts:314-319`) with the
fixed name `matches-sidecar-sync`:

```sql
-- 1. Acquire only if free or expired. One statement, no read-then-write.
INSERT INTO pipeline_leases (lease_name, owner_token, acquired_at, expires_at)
VALUES ('matches-sidecar-sync', ?owner, ?now, ?expires)
ON CONFLICT(lease_name) DO UPDATE
  SET owner_token = ?owner, acquired_at = ?now, expires_at = ?expires
  WHERE pipeline_leases.expires_at < ?now
    OR pipeline_leases.owner_token = ?owner
RETURNING owner_token;
```

`RETURNING` empty → another instance holds the lease → respond
`{ granted: false, reason: 'sync_in_progress' }` and **make no provider call**.
Lease TTL is 20 min (> the 15 min cron wall and > the 259 s run); it is renewed
between plan items only if the remaining plan could exceed the TTL (it cannot
today, but the renewal is cheap and keeps the invariant true if the plan grows).
A run releases the lease in its settlement; if settlement never arrives, the
lease expires and the reservation is handled by §7.4.

The lease is also the **global rate-limit coordinator for this project**: with
one run in flight, the provider sees a single 6–7 s request stream, which is the
only way to stay under 10/min without a per-request round trip to D1. It does
**not** control other clients using the same key; that is detected by
reconciliation, not prevented.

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

-- 0b. Record the observation, if the caller supplied a fresh one (same UTC day,
--     observed < 10 min ago). `/status` supplies provider_used directly as
--     `requests.current` (USED), and provider_limit as `requests.limit_day`;
--     a header supplies provider_used as `limit - x-ratelimit-requests-remaining`.
--     `external_used` and `overcommitted` are recomputed from the same inputs.
UPDATE quota_ledger
SET provider_used = COALESCE(?observationUsed, provider_used),
    provider_limit_seen = COALESCE(?observationLimit, provider_limit_seen),
    limit_total = CASE
      WHEN ?observationLimit IS NOT NULL AND enforcement = 'daily'
        THEN ?observationLimit          -- provider is authoritative, up or down
      ELSE limit_total END,
    observed_at = COALESCE(?observedAt, observed_at),
    observation_source = COALESCE(?observationSource, observation_source),
    external_used = CASE
      WHEN ?observationUsed IS NULL AND provider_used IS NULL THEN external_used
      ELSE MAX(0, COALESCE(?observationUsed, provider_used) - used - reserved) END,
    overcommitted = CASE
      WHEN ?observationLimit IS NULL AND ?observationUsed IS NULL THEN overcommitted
      WHEN ?observationLimit IS NOT NULL
       AND used + reserved
           + MAX(0, COALESCE(?observationUsed, provider_used) - used - reserved)
           > ?observationLimit THEN 1
      ELSE 0 END,
    updated_at = ?now
WHERE provider = ?p AND quota_day = ?d;

-- 1. Lease (as above). If it returns nothing, the batch still commits 0a/0b;
--    the endpoint answers sync_in_progress and stops.
-- 2. Insert the reservation only if this owner holds the lease and the guard
--    passes. NOT EXISTS makes the insert idempotent by reservation id.
INSERT INTO quota_reservations
  (reservation_id, provider, quota_day, purpose, phase, owner_token, requested,
   request_digest, plan_digest, state, expires_at)
SELECT ?id, ?p, ?d, ?purpose, ?phase, ?owner, ?n, ?digest, ?plan, 'reserved', ?exp
FROM quota_ledger
WHERE provider = ?p AND quota_day = ?d
  AND EXISTS (SELECT 1 FROM pipeline_leases
              WHERE lease_name = 'matches-sidecar-sync' AND owner_token = ?owner)
  AND (
        enforcement = 'rate_only'
        OR (overcommitted = 0
            AND limit_total IS NOT NULL
            AND used + reserved + external_used + ?n <= limit_total - ?buffer)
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
                AND owner_token = ?owner AND request_digest = ?digest);

-- 4. Mark the debit applied (same transaction; a crash cannot split 3 and 4).
UPDATE quota_reservations
SET debited = 1
WHERE reservation_id = ?id AND debited = 0
  AND state = 'reserved' AND owner_token = ?owner AND request_digest = ?digest;

-- 5. If the reservation was denied, release the lease we just took.
DELETE FROM pipeline_leases
WHERE lease_name = 'matches-sidecar-sync' AND owner_token = ?owner
  AND NOT EXISTS (SELECT 1 FROM quota_reservations WHERE reservation_id = ?id);
```

Then read the reservation row and answer:

| Observed row | Response |
| --- | --- |
| `state = 'reserved'`, digest and owner match | `granted: true` (idempotent replay returns the same envelope) |
| `state = 'settled'` or `'abandoned'`, same id | `409 reservation_closed`; the grant cannot be replayed or re-debited |
| row exists, digest or owner differs | `409 reservation_conflict`; no debit happened (statement 3 required equality) |
| no row | `granted: false` + reason (`quota_denied`, `quota_unknown`, `overcommitted`, `cap_exceeded`, `sync_in_progress`) |

Statement 2 also requires that this owner still holds `pipeline_leases`, so a
caller that lost the lease between statements 1 and 2 cannot obtain a grant.
Statement 1 runs before 2 in the same batch, which is why the lease check is
satisfied for a legitimate claim; a denied claim deletes only its own lease in
statement 5.

**R-02 behaviours covered by this shape:**

* *Idempotent replay* — a retried claim with the same id and the same inputs
  returns the original grant without a second debit (statements 2–4 are keyed
  on `debited = 0` and `NOT EXISTS`).
* *Lost response* — the caller cannot distinguish "lost response" from "never
  sent", so it retries with the same `reservationId` and gets the same answer.
  It must never mint a new id for a retry.
* *Conflicting parameters* — same id with a different provider, day, purpose,
  count, owner or digest is a conflict, not a new grant.
* *Two instances, one envelope* — the digest includes `ownerToken`; the second
  owner cannot debit, cannot settle and cannot release. The lease stops the
  second instance even earlier.
* *Denied claims are not persisted* — a later retry re-evaluates. Idempotency
  is a property of grants, not of refusals; this is documented so callers do
  not cache a refusal as final.

If the deployed SQLite build rejects `INSERT … SELECT` with an `ON CONFLICT`
clause, the same guarantees hold with `NOT EXISTS` (used above); no version
depends on UPSERT-with-SELECT.

### 7.3 Settlement (exactly once, per envelope)

The sidecar appends both envelopes to the existing ingest request, so
settlement costs no extra subrequest and is applied even when the catalog, some
competitions or football-data failed:

```
payload.quota = [
  { phase: 'catalog',  reservationId, ownerToken, consumed: 1,
    providerRemainingAfter, observation? },
  { phase: 'fixtures', reservationId, ownerToken, consumed, planDigest,
    providerRemainingAfter, observation? }
]
```

`consumed = 0` is valid for a fixtures envelope that was claimed but never
used (for example a `00:00 UTC` stop immediately after the claim); the whole
envelope is then released. `consumed = 1` for the catalog envelope even when
`/leagues` returned an error, because the call was attempted (§7.5 rule 6).

`lib/matches/ingest.server.ts` settles each envelope in one batch (the
statements below run once per entry):

```sql
-- 1. Transition once. A replay finds state = 'settled' and matches nothing.
--    requested/purpose/provider/quota_day are taken from the ROW, not trusted
--    from the payload; the payload only supplies consumed + observation.
UPDATE quota_reservations
SET state = 'settled', consumed = ?consumed, settled_at = ?now,
    provider_remaining_after = ?remaining, run_id = ?runId
WHERE reservation_id = ?id AND state = 'reserved' AND owner_token = ?owner
RETURNING requested, purpose, provider, quota_day;

-- 2. Move reserved → used exactly once, keyed on ledger_applied_at.
UPDATE quota_ledger
SET used = used + ?consumed,
    reserved = reserved - ?requested,
    used_schedule = used_schedule + CASE WHEN ?purpose = 'schedule' THEN ?consumed ELSE 0 END,
    used_retry    = used_retry    + CASE WHEN ?purpose = 'retry'    THEN ?consumed ELSE 0 END,
    used_manual   = used_manual   + CASE WHEN ?purpose = 'manual'   THEN ?consumed ELSE 0 END,
    reserved_schedule = reserved_schedule - CASE WHEN ?purpose = 'schedule' THEN ?requested ELSE 0 END,
    reserved_retry    = reserved_retry    - CASE WHEN ?purpose = 'retry'    THEN ?requested ELSE 0 END,
    reserved_manual   = reserved_manual   - CASE WHEN ?purpose = 'manual'   THEN ?requested ELSE 0 END,
    released = released + (?requested - ?consumed),
    updated_at = ?now
WHERE provider = ?p AND quota_day = ?d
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
WHERE provider = ?p AND quota_day = ?d;
```

`consumed` is the number of **attempted** provider calls (not successful ones):
a `429`, a `500`, a timeout and a `200`-with-`errors` all count 1. The provider
does not document partial charging and the conservative assumption is the safe
one (§14, U-02). `consumed > requested` is rejected by the CHECK constraint and
by the endpoint validator.

If the ingest POST fails (network, 5xx, 2 MB rejection), the reservation stays
`reserved`; nothing is refunded. The next preflight reconciles it. This is the
intended asymmetry: lost evidence costs freshness, never correctness.

### 7.4 Release: evidence, never aggregation (R-03)

`/status` and headers only expose **totals**. A total lower than
`used + reserved` cannot prove that a reservation was unused — the owner may
still be spending it. Therefore release requires **all** of:

1. `state = 'reserved'` and `expires_at < now`;
2. the owner's lease is no longer held by that owner (it expired or was
   released), i.e. the run cannot still be executing;
3. a provider observation taken **after** `expires_at`;
4. a measured surplus: `gap = used + reserved + external_used − provider_used > 0`.

Release then returns `min(gap, Σ expired, owner-dead reservations)`, oldest
first, and only that many units. It never touches a live reservation, never
uses a single aggregate to release a set, and never releases more than the
observed surplus.

```sql
-- One reservation at a time, in the same batch as the observation.
UPDATE quota_ledger
SET reserved = reserved - r.requested,
    reserved_schedule = reserved_schedule - CASE WHEN r.purpose = 'schedule' THEN r.requested ELSE 0 END,
    reserved_retry    = reserved_retry    - CASE WHEN r.purpose = 'retry'    THEN r.requested ELSE 0 END,
    reserved_manual   = reserved_manual   - CASE WHEN r.purpose = 'manual'   THEN r.requested ELSE 0 END,
    released = released + r.requested,
    updated_at = ?now
FROM quota_reservations r
WHERE r.reservation_id = ?id
  AND r.state = 'abandoned' AND r.released_at IS NULL AND r.debited = 1
  AND ?observedFresh = 1
  AND used + reserved + external_used - r.requested >= provider_used;

UPDATE quota_reservations SET released_at = ?now
WHERE reservation_id = ?id AND state = 'abandoned' AND released_at IS NULL;
```

Marking a reservation `abandoned` is a separate, safe step: it records "the
owner is gone" without changing any counter. Only the release above returns
budget, and it is idempotent through `released_at`.

The three buckets are therefore never conflated:

| Bucket | Grows on | Shrinks on | Can block a run |
| --- | --- | --- | --- |
| `used` | settlement with `consumed` | never (same day) | yes |
| `reserved` | claim | settlement, evidence-based release | yes |
| `external_used` | provider observation above our total | provider observation below it | yes |

### 7.5 Reconciliation (R-01, R-03)

Preconditions for using an observation: same UTC day, and no older than 10 min
for a claim decision (older observations may still update `provider_used` for
audit but do not gate the claim).

```
provider_used  = limit_day - requests.current         # /status: current is USED
                 limit_day - x-ratelimit-requests-remaining   # header: value is REMAINING
provider_limit = requests.limit_day
                 x-ratelimit-requests-limit
external_used  = max(0, provider_used - used - reserved)
```

Rules:

1. **No downward correction of `used`.** If `provider_used < used`, the
   provider simply charged fewer calls than we assumed (for example, it may not
   charge errors). We do not rewrite `used`; we expose the surplus only through
   `reserved` release (§7.4) and through the availability formula below. This
   keeps every local number conservative.
2. **Availability is the minimum of both views**, so an optimistic ledger can
   never outrun the provider:

   ```
   available_ledger   = limit_total - used - reserved - external_used - buffer
   available_provider = provider_remaining - buffer        (only if observation fresh)
   available          = min(available_ledger, available_provider)
   ```

3. **Limit decrease** — an observed `limit_day` below the stored `limit_total`
   replaces it (provider is authoritative). Live reservations are **not**
   cancelled: they were granted under the old limit. If
   `used + reserved + external_used > limit_total`, set `overcommitted = 1`,
   deny all new claims for that day, and surface `limit_reduced` in the run
   record. A limit increase is applied the same way and simply re-opens
   capacity.
4. **Day rollover** — a `provider_used` that *decreases* across an observation
   is evidence of a reset, not of spend returning. The new day gets a new row
   with `used = reserved = external_used = 0`; the previous row is never
   credited.
5. **Header observations** update `provider_remaining`/`observed_at` only, and
   never release reservations; they are too low-resolution to prove anything
   about an individual envelope.
6. **Missing headers** on a response are not an error: the request still counts
   1. Only a missing or unparsable `/status` on a day with no ledger row is
   fatal (§8).
7. **football-data** (`rate_only`) never gates a claim on a daily total and is
   **not claimed at all** in 1A-6b: there is no daily cap to protect, so a
   reservation would add a subrequest and a failure mode without preventing an
   outage. Its `X-RequestsAvailable` and `X-RequestCounter-Reset` feed the
   per-minute wait decision, and only the last observation is recorded
   (`provider_used`, `observed_at`, `observation_source = 'header'`) for audit.
   `used` is not incremented for this provider.

### 7.6 Per-minute pacing

* Keep the 7 s interval (≈8.57/min, one request in flight).
* A floor of 6 s (10/min) is the absolute minimum; never lower it to "catch
  up" after a failure.
* Before each request, read the last response's `X-RateLimit-Remaining`; if it
  is ≤ 2, wait until the next minute window instead of spending the last units.
* football-data: 6 calls in `Promise.all` is exactly the 6-connection ceiling
  and 6/10 of the minute cap; a single retry would exceed 10/min, so a failed
  football-data call is not retried inside the run.
* On `429`: stop the run, do not retry inside the run, settle what was spent,
  mark the remaining items `quota_rate_limited`.

### 7.7 Day boundary

A run fixes its `quota_day` at preflight and sends it with both claims. If the
clock reaches 00:00 UTC before claim B, the run stops, settles the catalog
envelope against the old day, marks the remaining plan items
`quota_day_boundary`, and does not claim or spend under the new day. A run never
mixes two days' budgets, even though the two envelopes are settled in one
ingest request: each settlement carries the `quota_day` recorded on its
reservation, and `day_mismatch` is rejected. With the current cron only a manual
run can hit this.

---

## 8. Fail-closed matrix

| Condition | Detection | Behaviour | Run status | Competition state |
| --- | --- | --- | --- | --- |
| Missing API-Football key | `env.API_FOOTBALL_KEY` empty | Stop before any request (already implemented) | `failed` / `missing_secret` | unchanged |
| Ledger endpoint unreachable / 5xx / timeout | claim A not 2xx | **Zero** provider calls | `failed` / `quota_store_unavailable` | not attempted |
| Another instance holds the lease | claim A returns `sync_in_progress` | **Zero** provider calls; no retry inside the run | `failed` / `sync_in_progress` | unchanged |
| Daily limit unknown (API-Football, no same-day row) | `limit_total` NULL after claim A created the row | Refuse; release the lease | `failed` / `quota_unknown` | not attempted |
| Insufficient budget for the required plan | claim B `granted: false` | Catalog unit already spent; **zero fixture calls** (or an explicit, reported reduction, §10) | `failed` or `partial` / `quota_denied` | `failed` + `quota_denied` |
| Catalog request fails | `/leagues` non-2xx or unparsable | Settle A with `consumed = 1`; no fixture claim; no fixtures | `failed` / `catalog_unavailable` | `failed` + `catalog_unavailable` |
| Observed limit dropped below committed usage | `overcommitted = 1` | Refuse new claims for the day | `failed` / `limit_reduced` | not attempted |
| Purpose cap reached (e.g. manual while schedule unused) | cap guard | Refuse that purpose only | `failed` / `cap_exceeded` | not attempted |
| `/status` fails but a same-day row exists | observation error | Proceed on the ledger, tag the run | `partial` (degraded) | normal |
| Provider `429` / per-minute limit | HTTP 429 or `errors.rateLimit` | Stop immediately; no in-run retry | `partial` / `quota_rate_limited` | remaining `failed` + `quota_rate_limited` |
| Provider 200 + quota `errors` | `providerFailureClass` | Stop, reconcile | `partial` / `quota_provider_exhausted` | remaining `failed` |
| Auth / plan error | `errors.token` / `errors.plan` | Stop; do not mark competitions as "missing" | `failed` / `provider_auth` | `failed` + `provider_auth` |
| Missing quota headers on a response | header lookup empty | Count the request as 1; do not infer remaining; continue | unchanged | unchanged |
| Worker evicted mid-run | no settlement arrives | Reservation stays `reserved`; abandoned + evidence-based release later (§7.4) | last known | unchanged |
| `00:00 UTC` reached mid-run | clock check before each request | Stop; defer remaining items | `partial` / `quota_day_boundary` | remaining not attempted |
| Ingest POST fails after spend | non-2xx | Reservation stays `reserved`; no data written; reconciled later | `failed` | not attempted |
| Counter self-check fails | `counter_mismatch = 1` | Refuse new claims for the day; report | `failed` / `quota_counter_mismatch` | not attempted |

A run may never end as `succeeded` if any required item was dropped for budget
reasons (§10).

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
| Drift handling | `external_used` + availability minimum | per-minute wait only |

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
syncing. The governance layer must detect the boundary, apply the policy, and
report the reduced coverage instead of pretending success. A paid plan removes
the constraint and changes only `limit_total`.

---

## 10. Required seasons and "not full success"

**R-05 — fix the set before reducing anything.** The required set is computed
once per run from the catalog and the 42-day window, **after** the catalog
envelope is spent and **before** any fixture unit is claimed:

```
requiredPlan = [ (leagueId, season) … ]      // every overlapping season
planDigest   = hash(provider, quotaDay, requiredPlan)
```

`planDigest` is sent with claim B and stored in the fixtures reservation, then
forwarded to ingest, so the run record can state exactly which required items
existed, independently of which ones were requested. The catalog envelope has
no plan digest: it is the 1-unit cost of learning the plan.

Reduction happens only **after** the digest is fixed:

| Mode | Behaviour |
| --- | --- |
| `A` (default) | Claim B requests exactly `|requiredPlan|`. If it is denied, the run makes **zero** fixture calls; every required item is reported `quota_denied`. The 1 catalog unit is already spent and is settled. |
| `B` (opt-in policy) | Claim B requests only a priority prefix that fits. Unrequested items are still reported `quota_denied`, and the run is `partial`. The digest still covers the full plan. |

Neither mode may describe an unrequested item as successful. Mapping to the
existing tables (no schema change needed for reporting):

| Run outcome for the competition | `last_attempt_status` | `last_error_summary` | `last_succeeded_at` |
| --- | --- | --- | --- |
| Every planned season answered | `succeeded` | `NULL` | advances |
| Some seasons answered, others quota-denied / 429 | `partial` | `quota_denied:<league>:<season>` | unchanged |
| No season attempted because the budget was gone | `failed` | `quota_denied` | unchanged |
| Provider unreachable / auth | `failed` | provider class | unchanged |

`fixture_sync_runs.status` follows the same rule: any planned item not
attempted makes the run `partial` or `failed`, never `succeeded`.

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
| Reconcile + release only (folded into claim A) | 0–1 | 1 | 0 | 0 | 0 | 0 | **1–2** | 48–49 |

Notes:

* The claim endpoint's own D1 access is a subrequest of the **Sites Worker**
  invocation, not of the sidecar, so it does not consume the sidecar's 50.
* `D` (football-data) is not preceded by a claim: that provider is audit-only
  in 1A-6b (§7.5 rule 7), so `C` counts the two API-Football envelopes only.
* Settlement is never a separate call — it is the existing ingest POST.
* A failed `fetch()` still counts as a subrequest because it was attempted;
  `S = 0` means skipped, not failed.
* Reconciliation and evidence-based release are statements inside the next
  claim batch (§7.4, §7.5), so they add no subrequest.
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
| Q-06 | Same id, different `purpose` / `provider` / `quota_day` | `409`; no debit |
| Q-07 | Same id, different `ownerToken` | `409`; no debit; no settlement possible |
| Q-08 | Lost response, caller retries with the same id | same grant; one debit |
| Q-09 | Caller retries with a **new** id after a lost response | second grant if budget allows (documented caller rule: never mint a new id on retry) |
| Q-10 | Denied claim retried after budget frees up | re-evaluated and may grant (denials are not persisted) |
| Q-11 | Claim while another owner holds the lease | `sync_in_progress`; 0 provider calls |
| Q-12 | Claim denied after the lease was taken | lease released in the same batch |

### Settlement and release (R-02, R-03)

| ID | Scenario | Expected |
| --- | --- | --- |
| Q-13 | Settle with `consumed < requested` | `used += consumed`, `reserved -= requested`, `released += diff` |
| Q-14 | Settle twice with the same payload | second is a no-op; no double debit |
| Q-15 | Settle with `consumed > requested` | rejected by validation and CHECK; nothing applied |
| Q-16 | Settle with a different owner token | rejected; reservation unchanged |
| Q-17 | Settle a reservation from the previous UTC day | rejected (`day_mismatch`) |
| Q-18 | Settlement never arrives | stays `reserved`; not released on a timer |
| Q-19 | Expired, owner-dead, provider surplus large | one release, oldest first, capped by the surplus |
| Q-20 | Expired, owner-dead, provider shows **no** surplus | no release |
| Q-21 | Live reservation with a provider surplus | never released |
| Q-22 | Release replayed | no second release (`released_at`) |
| Q-23 | Purpose counters after settle + release | `used_*` sum = `used`, `reserved_*` sum = `reserved` |

### Reconciliation and limit changes (R-01, R-03)

| ID | Scenario | Expected |
| --- | --- | --- |
| Q-24 | `/status` `limit_day=100, current=12` | `provider_used=12`, `remaining=88` (not 12) |
| Q-25 | Header `x-ratelimit-requests-remaining=40` | `provider_used = limit − 40` |
| Q-26 | Provider used > our `used + reserved` | difference goes to `external_used`; no release |
| Q-27 | Provider used < our `used` | `used` unchanged; availability from the min view |
| Q-28 | Availability: ledger 25, provider 10 | effective 10 |
| Q-29 | Limit drops from 100 to 80 with 90 committed | `limit_total=80`, `overcommitted=1`, new claims denied, live reservations untouched |
| Q-30 | Limit rises from 100 to 150 | capacity re-opens; no historical rewrite |
| Q-31 | Header/flags a day rollover (used decreases) | new day row; previous day not credited |
| Q-32 | Stale observation (> 10 min) | updates `provider_used` for audit; does not gate the claim |
| Q-33 | Observation from the previous UTC day | rejected for gating |
| Q-34 | `counter_mismatch` injected | claims denied with `quota_counter_mismatch` |

### Ordering, bootstrap, budget (R-04, R-05)

| ID | Scenario | Expected |
| --- | --- | --- |
| Q-35 | First run ever: no ledger row | claim A creates the day row, then grants 1 unit; `/leagues`, then the exact plan, then claim B |
| Q-36 | `/status` unreachable, no same-day row | claim A denied `quota_unknown`; 0 provider calls; no lasting lease |
| Q-37 | `/status` unreachable, same-day row present | proceeds on the ledger, run tagged `quota_observation_degraded` |
| Q-38 | Catalog succeeds, claim B denied (mode A) | 0 fixture calls; catalog envelope settled `consumed = 1`; all items `quota_denied` |
| Q-39 | Double-season plan with 20 remaining | mode A: claim B denied, no fixture calls, all items `quota_denied` |
| Q-40 | Mode B reduction | prefix claimed and requested, unrequested items `quota_denied`, run `partial` |
| Q-41 | Plan digest recorded before reduction | digest equals the full required set, even in mode B |
| Q-42 | Subrequest guard with 2 left and 3 required | `subrequest_budget_exhausted`; no overflow |
| Q-43 | 7 s pacing over 38 requests | ≤ 10 requests in any 60 s window |
| Q-44 | Per-minute header ≤ 2 before a request | waits for the window instead of spending |
| Q-51 | Both envelopes settled in one ingest | `used` grows by both consumed counts once; `reserved` cleared for both |
| Q-52 | Claim B replayed after settlement | `409 reservation_closed`; no re-debit |
| Q-53 | Same owner claims `fixtures` twice with different counts | `409`; unique `(owner_token, phase)` prevents the second envelope |
| Q-54 | Claim retried without an explicit id | server derives the same deterministic id and returns the original grant |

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

1. **Schema** — additive `drizzle/0004_match_quota_ledger.sql` + Drizzle
   definitions + journal/snapshot. Verify "fresh database" and "0000–0003
   upgrade" against an isolated local database. No remote migration.
2. **Ledger module** — `lib/matches/quota.server.ts`: claim (both phases),
   settle, release, reconcile, policy resolution, deterministic reservation
   ids, counter self-check. Unit tests Q-01–Q-34 against `node:sqlite`.
3. **Claim endpoint** — `POST /api/internal/matches-sidecar/quota/claim`,
   reusing `isAuthorizedMatchSidecar`; strict body validation (`phase`,
   `consumed ≤ requested`); lease + observation + guard + debit in one batch;
   unique `(owner_token, phase)`; never echoes account fields.
4. **Ingest settlement** — extend `parseMatchSyncPayload` with an optional
   `quota` **array** (one entry per envelope); settle each exactly once inside
   `ingestMatchSync`; link `quota_reservations.run_id`; same-day check.
5. **Sidecar preflight and ordering** — `/status` policy, owner token, claim A,
   `/leagues`, plan digest, claim B, envelope accounting, boundary check,
   subrequest guard.
6. **Error classes** — `quota_denied`, `quota_unknown`, `quota_store_unavailable`,
   `quota_rate_limited`, `quota_provider_exhausted`, `quota_day_boundary`,
   `quota_counter_mismatch`, `limit_reduced`, `cap_exceeded`,
   `sync_in_progress`, `subrequest_budget_exhausted`, `catalog_unavailable`,
   `reservation_conflict`, `reservation_closed`; map per §8 and §10.
7. **Policy configuration** — per-provider `enforcement`, fractional caps with
   the 60/20/10/10 example in tests only.
8. **Tests and validation** — Q-01–Q-54, existing behaviour suites,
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
| U-10 | Is `db.batch()` guaranteed to preserve statement order for `RETURNING` consumers? | The claim design reads the last statement's result | D1 documentation/experiment; today the design only relies on order within the batch |
| U-11 | Does a failed `fetch()` count as one subrequest, and do redirects add subrequests? | The double-season worst case is 49/50 (margin 1) | Stub Worker counting subrequests for a failed and a redirected call |
| U-12 | Does the deployed D1 SQLite accept `UPDATE … FROM` and `INSERT … SELECT` with the guards used here? | Release and claim SQL correctness | Local `node:sqlite` + a D1 staging query; documented `NOT EXISTS` fallback |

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
