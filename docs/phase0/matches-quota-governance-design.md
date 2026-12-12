# Matches quota governance — design (Phase 1A-6a)

Status: **design only**. No product code, schema, migration, deployment
configuration or provider call is changed by this document. The implementation
is Phase 1A-6b and requires a separate review.

Audit reference: [`matches-audit.md`](./matches-audit.md) M-09, M-10, M-11,
M-24–M-29, and the Phase 1 budget criteria in §7.2.A.3.

Branch: `feature/matches-p1a6a-design`, based on
`origin/development` @ `d400ef827257f5ecbba69e19081be2abaff5ac2d`.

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
   the same 100-request allowance.
4. Nothing reconciles the local view of spend against the provider's own
   counter, so drift (another client, another API-SPORTS sport, a dashboard
   test) is invisible.

The goal of Phase 1A-6 is a **daily ledger** that is authoritative for this
project, shared by every caller, and that fails closed. It is not a billing
system and it does not try to model the provider exactly; it aims to never
overspend and to correct itself from the provider's own numbers.

---

## 2. Verified provider facts

All figures below are from primary sources (URLs in §15), checked on
2026-12-12. Anything not verified is listed in §14.

| Fact | Value / behaviour |
| --- | --- |
| Free plan | 100 requests/day, 10 requests/minute |
| Paid plans | Pro 7,500/day @300/min; Ultra 75,000/day @450/min; Mega 150,000/day @900/min |
| Daily reset (direct dashboard subscription, which this project uses) | **00:00:00 UTC**, daily; **unused requests are lost** |
| Daily reset (RapidAPI resale) | rolling 24 h from subscription time — *not* this project's path |
| Daily headers | `x-ratelimit-requests-limit`, `x-ratelimit-requests-remaining` |
| Per-minute headers | `X-RateLimit-Limit`, `X-RateLimit-Remaining` |
| Header presence | Observed on successful responses. Provider samples show them **absent on some rejected requests**, so a client must tolerate missing headers. |
| `/status` | Free (does not count against the daily quota); returns `requests.current` and `requests.limit_day` |
| Over-limit behaviour | Per-minute overage → `429`; daily exhaustion → `200` with an `errors` payload and an empty `response`. Repeated per-minute bursts can trigger a firewall block **without notice**, by key *and* by IP. |
| Request metering unit | One request per HTTP call; the provider does not document a partial charge. Conservative assumption: **every non-`/status` call costs 1**, including errors and 200-with-`errors`. |

Two design consequences follow immediately:

* The reset instant is a **UTC day boundary**, not "24 h after the last run".
  A ledger keyed by `YYYY-MM-DD` UTC matches the provider. The current cron
  runs at 18:17, 00:17, 06:17 and 12:17 UTC, and the longest run is ~260 s, so
  no scheduled run straddles the boundary. A manual run can, and must be
  stopped at the boundary rather than silently charged to the wrong day.
* The provider's remaining-requests number is the only trustworthy source of
  truth. A local counter is a *claim* that must be reconciled, never the
  authority.

---

## 3. Platform facts (Cloudflare)

| Product | Atomicity | Durability / consistency | Free-tier quota | Deployment cost |
| --- | --- | --- | --- | --- |
| **D1** | `BEGIN`/`COMMIT` rejected; `db.batch([...])` runs in one SQLite transaction; a guarded `UPDATE … WHERE … RETURNING` is the documented pattern for debiting a balance without a read-then-write race. One database is single-threaded and processes queries one at a time. | Strongly consistent on the single primary; read replication is opt-in and would need session/bookmark reads for the ledger. | 5 M rows read/day, 100 k rows written/day, 5 GB/account, 500 MB/database, 10 databases, 50 queries per Worker invocation, 6 simultaneous connections, 30 s max query | **None** — the database, binding and migration path already exist |
| **Durable Objects (SQLite)** | Single-threaded per object; `transactionSync()` allows read-and-branch inside one transaction; storage is transactional. | Strongly consistent per object; alarms are at-least-once with 6 retries; 15 min alarm wall time. | 100 k requests/day, 5 M rows read/day, 100 k rows written/day, 5 GB storage, 100 classes | New class, new binding, DO migration, new failure domain, plus a second source of truth next to D1 |
| **Workers KV** | None. Documented as "not ideal … where you need support for atomic operations". | Eventually consistent; up to 60 s+ elsewhere; negative lookups cached. | 100 k reads/day, 1 k writes/day, **1 write/s per key** | Small, but unusable as a counter |
| **Queues / Workflows** | n/a | At-least-once delivery; adds a new product and consumer | Queue has free limits but the ledger still needs a store | New product, new consumer, no atomic counter |
| **Cache API / R2** | n/a | Cache is per-colo and evictable | n/a | Not a ledger |

The governing constraint is the **Workers Free subrequest budget: 50 per
invocation**. The current double-season run already uses 39 provider calls +
6 football-data calls + 1 ingest POST = 46. Any design that adds one HTTP
round-trip *per provider request* is impossible on the free plan
(39 reservations + 39 calls + 6 + 1 > 50). This single number decides the
reservation granularity in §7.

---

## 4. Architecture options

### A. D1 ledger, written by the Sites Worker (recommended)

New tables in the existing D1 database. The sidecar reserves through one
internal HTTPS endpoint on the existing Sites Worker, then settles the
reservation inside the existing ingest request. The Sites Worker remains the
only writer.

* Atomicity: guarded `UPDATE … RETURNING` + `db.batch()`.
* Consistency: one primary, single-threaded, serialised writes.
* Cost: zero new products, zero new bindings, zero new deployment targets.
* Cost per run: **+1 subrequest** (reserve). Settlement rides on the ingest POST.
* Failure domain: unchanged (the sidecar already cannot complete a run without
  the Sites Worker).

### B. D1 ledger, written directly by the sidecar

Add a D1 binding to `matches-sidecar/wrangler.jsonc`. Removes the extra hop.

* Saves 1 subrequest.
* Gives the sidecar a second write path into D1, bypassing the ingest
  validation boundary that Phase 1A-4b deliberately established.
* Manual runs triggered from the Sites side would then have **two** writers with
  different code paths. Rejected: the trust boundary is worth more than one
  subrequest.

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
  one transaction. A single guarded `UPDATE` already covers the counter, and
  the one place that genuinely needs read-then-branch (per-day policy
  selection) is trivially expressible as a `WHERE` clause.

### D. Workers KV counter

Rejected outright: no atomicity, 1 write/s/key, up to 60 s of staleness, and
negative caching. A read-modify-write on KV is a guaranteed double-spend under
concurrent cron and manual runs. KV Instant is private beta and not a
dependency we may take.

### E. Do nothing (rely on the provider's 429)

Rejected: the provider documents that bursts can cause a firewall block by key
**and by IP**, and that a daily exhaustion returns HTTP 200 with an empty body.
"Let the provider say no" converts a recoverable budget problem into an outage
that also affects any other tool using the key.

### Comparison

| Criterion | A (D1 + Sites) | B (D1 + sidecar) | C (DO) | D (KV) | E (none) |
| --- | --- | --- | --- | --- | --- |
| Atomic debit without race | Yes | Yes | Yes | No | No |
| Durable across restarts | Yes | Yes | Yes | Yes | n/a |
| Safe with concurrent runs | Yes | Yes | Yes | No | No |
| Extra free-tier cost | ~0 | ~0 | 100 k req/day, 100 k writes/day | 1 k writes/day | 0 |
| Extra subrequests/run | 1 | 0 | 1–2 | 1–2 | 0 |
| New deployment surface | No | Binding | Class + binding + migration | Binding | No |
| Single source of truth with runs | Yes | Yes | No | No | n/a |
| Verdict | **Adopt** | Reject | Reject (keep as fallback) | Reject | Reject |

---

## 5. Recommended architecture

```
scheduled() ─┐
manual run ──┼─► runScheduledMatchSync()
retry ───────┘        │
                      │ 1. POST /api/internal/matches-sidecar/quota/reserve
                      │    { provider, purpose, requested, planDigest }
                      │    ← { reservationId, granted, remaining, limit, source }
                      │      (atomic guarded UPDATE; 0 provider calls if denied)
                      ▼
                GET /status (free, 1 subrequest)  ──► reconcile ledger vs provider
                      │
                      ▼
              for each planned league/season:
                   if envelope exhausted → stop, mark remaining seasons
                                           quota_denied (never "succeeded")
                   GET /fixtures (7 s pacing, 1 unit consumed)
                   record { seq, leagueId, season, outcome, remainingAfter }
                      │
                      ▼
              POST /api/internal/matches-sidecar/ingest
                   payload.quota = { reservationId, consumed, providerRemaining, limit }
                   → settled in the same request as the run + fixtures write
                   → if this POST fails, the reservation stays reserved and the
                     next preflight reconciles it from /status
```

### Invariants

| ID | Invariant |
| --- | --- |
| I-1 | No provider request is made unless an unconsumed unit was claimed **before** the request, in a durable store. |
| I-2 | A claim is released only by an authoritative observation (provider header or `/status`) or by an explicit settlement carrying a consumed count. **Never** by a timeout, restart or crash. |
| I-3 | `reserved + used ≤ limit_total − safety_buffer` holds for every committed state. |
| I-4 | A ledger day is append-only after it closes; only the same day may be corrected, and only downward in `remaining` (upward requires a provider observation). |
| I-5 | Any doubt — missing secret, unreachable ledger, unknown limit, unparsable provider answer — stops the run before the first provider call. |

Because of I-2, the ledger can only ever be **over-conservative**: a lost
settlement costs budget until the next `/status` reconcile, and can never cause
a second spend of the same unit.

---

## 6. Data model (proposed; not applied)

Additive migration `drizzle/0004_match_quota_ledger.sql`, local verification
only. No existing table or applied migration is modified.

```sql
CREATE TABLE `quota_ledger` (
  `provider`            text    NOT NULL,          -- 'api_football' | 'football_data'
  `quota_day`           text    NOT NULL,          -- 'YYYY-MM-DD' in UTC
  `limit_total`         integer,                   -- NULL = unknown → fail closed
  `used`                integer NOT NULL DEFAULT 0,
  `reserved`            integer NOT NULL DEFAULT 0,
  `used_schedule`       integer NOT NULL DEFAULT 0,
  `used_retry`          integer NOT NULL DEFAULT 0,
  `used_manual`         integer NOT NULL DEFAULT 0,
  `reserved_schedule`   integer NOT NULL DEFAULT 0,
  `reserved_retry`      integer NOT NULL DEFAULT 0,
  `reserved_manual`     integer NOT NULL DEFAULT 0,
  `provider_remaining`  integer,                   -- last authoritative observation
  `observed_at`         text,
  `observation_source`  text,                      -- 'status' | 'header' | 'config'
  `updated_at`          text NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`provider`, `quota_day`),
  CHECK (`used` >= 0 AND `reserved` >= 0),
  CHECK (`limit_total` IS NULL OR `used` + `reserved` <= `limit_total`),
  CHECK (`used_schedule` + `used_retry` + `used_manual` = `used`),
  CHECK (`reserved_schedule` + `reserved_retry` + `reserved_manual` = `reserved`)
);

CREATE TABLE `quota_reservations` (
  `reservation_id`         text PRIMARY KEY,
  `run_id`                 text,                   -- ingest run id once known
  `provider`               text NOT NULL,
  `quota_day`              text NOT NULL,
  `purpose`                text NOT NULL CHECK (`purpose` IN ('schedule','retry','manual')),
  `requested`              integer NOT NULL CHECK (`requested` > 0),
  `consumed`               integer CHECK (`consumed` IS NULL OR `consumed` BETWEEN 0 AND `requested`),
  `provider_remaining_after` integer,
  `state`                  text NOT NULL CHECK (`state` IN ('reserved','settled','denied','abandoned')),
  `plan_digest`            text,                   -- hash of the league/season plan
  `created_at`             text NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `expires_at`             text NOT NULL,
  `settled_at`             text,
  FOREIGN KEY (`provider`, `quota_day`) REFERENCES `quota_ledger`(`provider`, `quota_day`)
);

CREATE INDEX `quota_reservations_open_idx`
  ON `quota_reservations`(`state`, `expires_at`);
CREATE INDEX `quota_reservations_day_idx`
  ON `quota_reservations`(`provider`, `quota_day`, `state`);
```

Semantics:

* `limit_total` is `NULL` until an authoritative observation exists. A `NULL`
  limit is **not** an unlimited budget; it is "unknown" and blocks runs (I-5).
  It is filled from `x-ratelimit-requests-limit` or `/status …limit_day`.
* `used` counts requests that the ledger believes were spent. `reserved` counts
  units claimed by an open run. `used + reserved` is the pessimistic total.
* The three-purpose split exists so the policy in §9 can reserve retry and
  manual headroom without a second table. The CHECK constraints keep the split
  equal to the totals, so the split can never drift.
* `quota_reservations` is the audit trail. One row per run envelope, not per
  request; per-request detail stays in the run's `plan_digest`/log until a
  concrete need for a `quota_request_log` table appears (see §14).

Row budget: worst case ≈ 4 scheduled reservations + a few manual + drift
corrections per day, i.e. well under 100 rows/day. The FREE limits are 100,000
rows written/day and 5 M rows read/day, so the ledger is not a quota risk.
Queries per invocation stay at 1–2 batches; the ingest path already chunks at
75 statements per `db.batch()` (`lib/matches/ingest.server.ts:55-59`).

---

## 7. Atomic reservation

### 7.1 Claim (one `db.batch()`, one transaction)

The caller supplies a fresh `reservationId` (UUID/ULID) and the requested unit
count. The batch is ordered so that a denied claim leaves no trace:

```sql
-- 1. Ensure the day exists without inventing a limit.
INSERT INTO quota_ledger (provider, quota_day, limit_total, observation_source)
VALUES (?1, ?2, ?3, ?4)
ON CONFLICT (provider, quota_day) DO NOTHING;

-- 2. Insert the reservation only if the guard passes. limit_total IS NULL
--    fails the guard, which is the fail-closed path for unknown quota.
INSERT INTO quota_reservations
  (reservation_id, provider, quota_day, purpose, requested, state, plan_digest, expires_at)
SELECT ?5, ?1, ?2, ?6, ?7, 'reserved', ?8, ?9
FROM quota_ledger
WHERE provider = ?1 AND quota_day = ?2
  AND limit_total IS NOT NULL
  AND used + reserved + ?7 <= limit_total - ?10        -- safety buffer
  AND CASE ?6
        WHEN 'schedule' THEN used_schedule + reserved_schedule + ?7 <= ?11
        WHEN 'retry'    THEN used_retry    + reserved_retry    + ?7 <= ?12
        ELSE                 used_manual   + reserved_manual   + ?7 <= ?13
      END;

-- 3. Debit only if step 2 actually inserted the row (same transaction,
--    so the two guards cannot disagree).
UPDATE quota_ledger
SET reserved = reserved + ?7,
    reserved_schedule = reserved_schedule + CASE WHEN ?6 = 'schedule' THEN ?7 ELSE 0 END,
    reserved_retry    = reserved_retry    + CASE WHEN ?6 = 'retry'    THEN ?7 ELSE 0 END,
    reserved_manual   = reserved_manual   + CASE WHEN ?6 = 'manual'   THEN ?7 ELSE 0 END,
    updated_at = ?14
WHERE provider = ?1 AND quota_day = ?2
  AND EXISTS (SELECT 1 FROM quota_reservations
              WHERE reservation_id = ?5 AND state = 'reserved')
RETURNING reserved, used, limit_total;
```

`RETURNING` an empty result means **denied**. The endpoint then responds
`{ granted: false, reason }`, writes nothing, and the sidecar makes **zero**
provider calls. Because all three statements run inside one `db.batch()`
transaction, a crash cannot leave a debit without a reservation row.

Why this is race-free: D1 executes a database's queries one at a time
(single-threaded primary), and the guard lives inside the `UPDATE`/`INSERT`
predicate rather than in application code. Two concurrent runs cannot both
observe "80 remaining" and both claim 20 — the second transaction re-evaluates
the predicate against the first transaction's committed value.

### 7.2 Reservation unit: envelope versus per request

Per-request round trips were evaluated and rejected for the scheduled path:
39 provider calls + 39 reservations + 6 football-data + 1 ingest + 1 `/status`
= 86 subrequests against a Free limit of 50. Even batching 5 units at a time
(≈8 extra calls) still overflows once the double-season plan is active.

The recommended unit is therefore a **run envelope**:

* one atomic claim of the plan size (`requested = plan.length`),
* each provider request consumes exactly one unit from that envelope; the run
  refuses to issue a request once the envelope is exhausted,
* every request is logged with its ordinal and the `remainingAfter` header, and
  the log is part of the settlement payload.

This still satisfies I-1 (a unit is claimed and durable *before* the request)
and I-3 (the ledger cannot be overdrawn), while costing one subrequest per run.

A **strict 1-unit mode** remains available for `purpose = 'manual'`, where the
plan is small (one league/season, or a single competition) and the subrequest
cost is negligible. Manual runs are also the place where an operator most wants
a request-by-request record, so strict mode is the natural default there.

### 7.3 Settlement

The settlement is appended to the existing ingest payload, so it costs no extra
subrequest and is applied even when some competitions failed:

```
payload.quota = {
  reservationId, consumed, providerRemainingAfter, limitTotal, purpose
}
```

`lib/matches/ingest.server.ts` then, in order: settles the reservation
(`state = 'settled'`, `consumed = ?`), moves `reserved → used` for exactly
`consumed`, and sets `quota_reservations.run_id` to the run id it generates.
The settlement statement is guarded so a replay cannot double-debit:

```sql
UPDATE quota_reservations
SET state = 'settled', consumed = ?2, provider_remaining_after = ?3, settled_at = ?4
WHERE reservation_id = ?1 AND state = 'reserved'
RETURNING requested;
```

If the ingest POST fails (network, 5xx, 2 MB rejection), the reservation stays
`reserved`; nothing is refunded. The next preflight reconciles (§7.5) and the
budget returns to a truthful state. This is the intended asymmetry: lost
evidence costs freshness, never correctness.

### 7.4 What "consumed" means

`consumed` is the number of *attempted* provider calls in the run, not the
number of successful ones. A `429`, a `500`, a timeout and a
`200`-with-`errors` all count 1. The provider does not document partial
charging and the conservative assumption is the safe one; §14 records this as
something to confirm with `/status` during the authorized stage.

`/status` itself is excluded from the count, consistent with the provider's
statement that it does not consume the daily quota. The ledger records it only
as an observation, never as usage.

### 7.5 Reconciliation

At the start of every run, before the claim:

1. Read the UTC day's ledger row.
2. Call `/status` (free) and read `requests.limit_day` and `requests.current`.
3. If the day row does not exist: create it with `observation_source = 'status'`.
4. If the row exists: `provider_used = limit_day - current`.
   * `provider_used > used` → debit the difference (drift from another client).
   * `provider_used < used` → credit the difference **only** when the last
     observation is from the same `quota_day` and `current` did not increase
     across the observation. A jump back to a high remaining value is evidence
     of a day rollover, not of a refund; handling it as a refund would let the
     ledger forget spend after 00:00 UTC.
5. Update `provider_remaining`, `observed_at`, `observation_source = 'status'`.
6. Only then claim the envelope.

Header reconciliation uses the same rule with a narrower scope: every response
updates `provider_remaining`/`observed_at` and may *lower* `used` only within
the same day and only up to the observed value. A header is never used to
credit across a boundary.

If `/status` is unavailable but a same-day row with a non-`NULL` limit exists,
the run may proceed on the ledger alone and is tagged
`quota_observation_degraded`. If there is no same-day row, the run is refused
(`quota_unknown`). This is the only degradation the design allows, and it is
visible in the run record.

### 7.6 Day boundary

A claim carries the `quota_day` it was made in. A run that reaches 00:00 UTC
stops, marks the remaining plan items `quota_day_boundary`, and leaves them for
the next round; it does not re-claim silently under the new day. With the
current cron (18:17, 00:17, 06:17, 12:17 UTC) and a ≤260 s run, only a manual
run can hit this.

### 7.7 Per-minute pacing

The daily ledger does not replace per-minute pacing. The provider's own article
recommends spreading calls and slowing down immediately on `429`.

* Keep the 7 s interval (≈8.57/min, one request in flight at a time).
* A coordinator-enforced floor of 6 s (10/min) is the absolute minimum; the
  interval must not be lowered to "catch up" after a failure.
* football-data keeps its `Promise.all` of 6 calls, which is exactly the
  6-simultaneous-connection ceiling and half the 10/min cap; the ledger records
  it under a separate `provider` row with a `NULL` daily limit and a per-minute
  guard only.
* On `429`: stop the run, do not retry inside the run, settle what was spent and
  mark the remaining items `quota_rate_limited`. The next round is ≥6 h away.

---

## 8. Fail-closed matrix

| Condition | Detection | Behaviour | Run status | Competition state |
| --- | --- | --- | --- | --- |
| Missing API-Football key | `env.API_FOOTBALL_KEY` empty | Stop before any request (already implemented) | `failed` / `missing_secret` | unchanged |
| Ledger endpoint unreachable / 5xx / timeout | reserve POST not 2xx | **Zero** provider calls | `failed` / `quota_store_unavailable` | not attempted |
| Ledger returns `granted: false` | `RETURNING` empty | **Zero** provider calls | `failed` / `quota_denied` | `failed` + `quota_denied` |
| Plan larger than remaining but above the minimum | guard fails on the plan size | Either shrink the plan to the granted size and mark the dropped items, or refuse — never issue the dropped requests | `partial` / `quota_denied` | dropped items `failed` + `quota_denied` |
| Daily limit unknown (`limit_total IS NULL`, no same-day row) | ledger row absent / no `/status` | Refuse | `failed` / `quota_unknown` | not attempted |
| `/status` fails but same-day row exists | observation error | Proceed on ledger, tag the run | `partial` (degraded) | normal |
| Provider `429` / per-minute limit | HTTP 429 or `errors.rateLimit` | Stop immediately; no in-run retry | `partial` / `quota_rate_limited` | remaining items `failed` + `quota_rate_limited` |
| Provider 200 + quota `errors` | `providerFailureClass` | Stop immediately, reconcile from `/status` | `partial` / `quota_provider_exhausted` | remaining items `failed` |
| Auth / plan error | `errors.token` / `errors.plan` | Stop; do not mark competitions as "missing" | `failed` / `provider_auth` | `failed` + `provider_auth` |
| Missing quota headers on a response | header lookup empty | Count the request as 1; do not infer a remaining value; do not fail the run | unchanged | unchanged |
| Worker evicted mid-run | no settlement arrives | Reservation stays `reserved`; reconciled next preflight | last known | unchanged |
| `00:00 UTC` reached mid-run | clock check before each request | Stop; defer remaining items | `partial` / `quota_day_boundary` | remaining items not attempted |
| Ingest POST fails after spend | non-2xx | Reservation stays `reserved`; no data written; reconciled later | `failed` | not attempted |

A run may never end as `succeeded` if any required item was dropped for budget
reasons. §10 defines "required".

---

## 9. Budget policy: 100/day is an assumption, not policy

### 9.1 Status of the number

`100 requests/day` is the **published Free plan allowance**. It is *not* a
verified measurement of this account: there is no authorized key, no dashboard
reading and no `/status` sample (audit §4.3.1, §8). The number is used here as
a scenario, and the design stores it as data (`limit_total`) so that a different
plan, a different allowance, or a provider change is a configuration/observation
change rather than a code change.

### 9.2 The illustrative split

A split of **schedule 60 / retry 20 / manual 10 / safety 10** is a plausible
policy. It is **not approved** and does not appear in code as a constant; it is
one row in the policy table below, and the design must behave correctly for any
values.

### 9.3 Schedule-frequency comparison (single-season, 20 requests/round)

| Rounds/day | Requests/round | API-FB/day | Share of 100 | Fits a 60 schedule budget? | Max staleness |
| --- | --- | --- | --- | --- | --- |
| 6 | 20 | 120 (+1) | 121 % | No | 4 h |
| **4 (current)** | 20 | **80 (+1)** | **81 %** | **No** | 6 h |
| 4 + daily catalog cache | 19 | 76 (+1) | 77 % | No | 6 h |
| 3 | 20 | 60 (+1) | 61 % | Only at exactly 60 + 1 | 8 h |
| 2 | 20 | 40 (+1) | 41 % | Yes (41 ≤ 60) | 12 h |
| 4, tiered (≈10/round) | 1 + 9 | 40 (+1) | 41 % | Yes | 6 h / 12 h |
| 4, tiered (≈15/round) | 1 + 14 | 60 (+1) | 61 % | At the limit | 6 h / 12 h |

Findings:

1. **Every 4-round schedule that fetches all 19 league-seasons is incompatible
   with a 60-request schedule budget.** 4 × 20 = 80 before any retry. The
   current configuration therefore cannot be made policy-compliant by adding a
   ledger alone; either the cadence, the per-round breadth, or the plan must
   change.
2. A 3-round schedule lands exactly on 60 (+1 for the catalog), leaving no
   room for the first round after a season boundary where two seasons per
   league become 39. It is a knife-edge, not a design.
3. A 2-round schedule is the only *full-breadth* option that fits, at the cost
   of 12 h staleness — acceptable for a fixture list, questionable for a
   matchday.
4. Tiering (priority competitions 4×/day, the rest 2×/day) fits 4 rounds/day
   *and* the budget. It is the only option that keeps current freshness for the
   competitions readers care about without reducing the round count.
5. Caching `/leagues` for the day saves only 3 requests/day, but it is free,
   recommended by the provider's own optimisation article, and removes the
   "catalog failed → 13 competitions misclassified" failure mode (M-27).

### 9.4 The double-season reality

Under the double-season assumption (39/round):

| Schedule | API-FB/day | Verdict |
| --- | --- | --- |
| 4 rounds | 156 | Exceeds 100 with **zero** retry/manual headroom |
| 3 rounds | 117 | Exceeds 100 |
| 2 rounds | 78 | Fits 100, but no retry and no manual headroom |
| 2 rounds, catalog cached | 77 | Fits, still no headroom |
| 4 rounds, tiered ≈10/round | 40 | Fits; drops breadth during the boundary window |

So the honest statement is: **during the season boundary, the Free plan cannot
support full-breadth 4-round syncing at all.** The governance layer must be able
to (a) detect the boundary, (b) choose a reduced plan from policy, and (c)
report the reduced coverage instead of pretending success. A paid plan removes
the constraint and changes only `limit_total`.

### 9.5 Policy as data

The policy is resolved at claim time from configuration + the observed limit:

```
schedule_cap  = f(limit_total)      # e.g. 60 % of the observed limit
retry_cap     = g(limit_total)      # e.g. 20 %
manual_cap    = h(limit_total)      # e.g. 10 %
safety_buffer = limit_total - caps  # e.g. 10 %
```

The defaults must remain valid if `limit_total` turns out to be 50, 100 or
7,500. Percentages (rather than the absolute 60/20/10) are the only defensible
form, because the absolute numbers encode an unverified plan. The 60/20/10/10
split is documented as the worked example that Phase 1A-6b tests use.

---

## 10. Required seasons and "not full success"

A competition is **required** in a run when the plan includes at least one of
its league-seasons. Two distinct outcomes must never be conflated:

* `provider returned no fixtures in the window` → legitimate empty success.
* `we did not ask the provider` → **not** a success, and must not advance
  `competition_sync_state.last_succeeded_at` (`docs/phase0/matches-per-competition-sync-proposal.md`).

Implementation without a schema change in this round:

| Run outcome for the competition | `last_attempt_status` | `last_error_summary` | `last_succeeded_at` |
| --- | --- | --- | --- |
| Every planned season answered | `succeeded` | `NULL` | advances |
| Some seasons answered, others quota-denied / 429 | `partial` | `quota_denied:<league>:<season>` | unchanged |
| No season attempted because the budget was gone | `failed` | `quota_denied` | unchanged |
| Provider unreachable / auth | `failed` | provider class | unchanged |

`fixture_sync_runs.status` follows the same rule: a run in which any planned
item was not attempted is `partial` or `failed`, never `succeeded`. This is the
mechanical guarantee behind "budget-blocked required seasons must not report
full success"; it reuses the existing CHECK values, so no schema change is
needed for the reporting path. (If a future phase wants an explicit
`skipped_quota` status, that is an additive CHECK migration, deliberately out
of scope here.)

---

## 11. Platform-limit check for the implementation

| Limit | Free | Worst case in this design | Margin |
| --- | --- | --- | --- |
| Subrequests / invocation | 50 | 39 fixtures + 1 catalog + 6 football-data + 1 `/status` + 1 reserve + 1 ingest = **49** | 1 |
| Subrequests, single-season | 50 | 19 + 1 + 6 + 1 + 1 + 1 = 29 | 21 |
| CPU / invocation | 10 ms | Unmeasured; parsing 19–39 JSON payloads is likely above 10 ms | **Risk — see §14** |
| Cron wall time | 15 min | 259 s pacing + network | ~5× |
| Simultaneous connections | 6 | football-data `Promise.all` of 6; API-Football is sequential at 7 s | 0 |
| D1 queries / invocation | 50 | ingest batches at 75 statements each + 1 settlement batch | ~48 |
| D1 rows written / day | 100 k | < 100 | ≈ 1000× |
| D1 rows read / day | 5 M | < 5 k | ≈ 1000× |
| DO requests / day | 100 k | not used | n/a |

The subrequest margin of **1** is the hard constraint on 1A-6b: the design may
not add another network call to the scheduled path. If a later phase needs one
(e.g. a second provider or an in-run retry), the run must either drop the
`/status` probe (degraded mode) or the account must move to Workers Paid
(10,000 subrequests).

---

## 12. Test matrix (offline; no provider key)

All tests use mocked `fetch`, a fake clock, and `node:sqlite` with the same
schema, in line with the existing behaviour-test harness.

| ID | Scenario | Expected |
| --- | --- | --- |
| Q-01 | Claim 20 with exactly 20 available | granted; `reserved = 20` |
| Q-02 | Claim 21 with 20 available | denied; `reserved` unchanged; 0 provider calls |
| Q-03 | Two claims of 20 against 30 available, interleaved | exactly one granted |
| Q-04 | `limit_total IS NULL` | denied, reason `quota_unknown` |
| Q-05 | Per-purpose cap exceeded (manual while schedule unused) | denied on the manual cap, not the total |
| Q-06 | Settle with `consumed < requested` | `used += consumed`, `reserved -= requested` |
| Q-07 | Settle twice (replay) | second is a no-op; no double debit |
| Q-08 | Settlement never arrives | reservation stays `reserved`; next run reconciles |
| Q-09 | `/status` shows more used than the ledger | ledger debits the difference |
| Q-10 | `/status` shows more remaining than the ledger, same day | ledger credits the difference |
| Q-11 | Remaining jumps up across 00:00 UTC | new day row; **no** credit to the old day |
| Q-12 | Run crosses 00:00 UTC | stops at boundary; items marked `quota_day_boundary` |
| Q-13 | `429` mid-run | stops; remaining items `quota_rate_limited`; no retry |
| Q-14 | `200` + quota `errors` | stops; `quota_provider_exhausted` |
| Q-15 | Ledger POST 500 | 0 provider calls; `quota_store_unavailable` |
| Q-16 | Response without rate-limit headers | still counts 1; run continues |
| Q-17 | Double-season plan with 20 remaining | no request is issued for items beyond the envelope |
| Q-18 | Any item not attempted | `competition_sync_state` not `succeeded`; `last_succeeded_at` unchanged |
| Q-19 | Schedule + retry + manual in one day | all draw on one `quota_ledger` row |
| Q-20 | 7 s pacing over 39 requests | ≤10 requests in any 60 s window |
| Q-21 | Composed subrequest count, worst case | 49 ≤ 50 |
| Q-22 | `/leagues` cached for the day | exactly one catalog request |
| Q-23 | Reconcile with no same-day row and `/status` failure | run refused |

Assertions target state, not log strings: ledger rows, reservation states,
provider-call counts, `competition_sync_state` and `fixture_sync_runs.status`.

---

## 13. Phase 1A-6b implementation plan

Ordered; each step is independently reviewable and none deploys.

1. **Schema** — additive `drizzle/0004_match_quota_ledger.sql` + Drizzle
   definitions + journal/snapshot. Verify "fresh database" and "0000–0003
   upgrade" against an isolated local database. No remote migration.
2. **Ledger module** — `lib/matches/quota.server.ts` (claim, settle, reconcile,
   policy resolution) with the exact guarded statements from §7; unit tests
   Q-01–Q-12 against `node:sqlite`.
3. **Reserve endpoint** — `POST /api/internal/matches-sidecar/quota/reserve`,
   reusing `isAuthorizedMatchSidecar`; strict body validation; single JSON
   response; no account fields echoed.
4. **Ingest settlement** — extend `parseMatchSyncPayload` with an optional
   `quota` block; settle inside `ingestMatchSync` and link
   `quota_reservations.run_id`. Reject a settlement whose reservation does not
   belong to the current day.
5. **Sidecar preflight** — `/status` probe, reconcile, claim, plan digest. Zero
   provider calls on any failure path.
6. **Sidecar run loop** — envelope accounting, boundary check, 429 stop,
   per-request log, settlement payload.
7. **Error classes and reporting** — `quota_denied`, `quota_unknown`,
   `quota_store_unavailable`, `quota_rate_limited`, `quota_provider_exhausted`,
   `quota_day_boundary`; map to `competition_sync_state` per §10.
8. **Catalog cache** — one `/leagues` fetch per UTC day, stored with the ledger
   or in the payload; removes 3 calls/day and the catalog-misclassification
   path.
9. **Policy configuration** — percentage caps with the 60/20/10/10 example in
   documentation and tests; no constant named after an unverified plan.
10. **Observability** — log reservation id, plan size, granted size, consumed,
    remaining-after, drift; never log the account block from `/status`.
11. **Validation** — behaviour tests, existing suites, `check-local`,
    `tsc --noEmit`, defect list; document that a green mock run is not
    production acceptance.

Explicitly **not** in 1A-6b: Durable Objects, KV, Queues, paid-plan decisions,
cron changes, remote migration, deployment, provider calls.

### Deferred decisions (need a human, not a design change)

* Whether to switch to a paid plan (removes the 100/day and 10 ms CPU
  constraints).
* Which competitions are tier-1 if tiered cadence is chosen.
* Whether retry is automatic (inside the next round) or operator-triggered.
* Whether a `quota_request_log` table is worth its rows.

---

## 14. Open questions and unverified assumptions

| # | Question | Why it matters | How to settle |
| --- | --- | --- | --- |
| U-01 | Is the account actually on Free with 100/day? | Every absolute policy number depends on it | `/status` with an authorized key |
| U-02 | Does a 4xx/5xx/timeout consume a daily request? | `consumed` may over-count | Compare `/status.requests.current` before/after a deliberate failure, in the authorized stage |
| U-03 | Do `/status.requests.current` and the headers share one counter and one reset instant? | Reconcile correctness | Same probe, around a known boundary |
| U-04 | Is the daily quota shared across API-SPORTS sport surfaces on the same key? | Another sport could silently consume the budget | Provider confirmation; the ledger is per-key either way |
| U-05 | Is the sidecar CPU-bound on the Free plan (10 ms)? | The run may already be unable to complete | Measure with Workers Logs / `wrangler tail` in a non-production account |
| U-06 | Does `ctx.waitUntil` inside `scheduled()` get the 15 min cron wall time or the 30 s post-response extension? | 259 s runs may be cut short | Runtime measurement; if 30 s applies, the run must be split |
| U-07 | How often do two seasons really overlap for all 19 league IDs? | 156/day is an assumption, not a measurement | Real catalog response in the authorized stage |
| U-08 | football-data daily allowance | The ledger stores `NULL` (unknown) for it | Provider documentation/account |

Until U-01, U-02 and U-05 are settled, the design's numbers are scenarios; the
*mechanisms* (guarded claim, shared ledger, fail-closed, reconcile) do not
depend on them.

---

## 15. Sources

Provider (checked 2026-12-12):

* Authentication, response headers, `/status` is quota-free — <https://www.api-football.com/documentation-v3#section/Authentication>
* Rate-limit mechanics, per-minute limits, firewall-block policy — <https://api-football.com/news/post/how-ratelimit-works>
* Daily quota reset at 00:00 UTC, unused requests lost, no overage on dashboard subscriptions — <https://www.api-football.com/terms>
* Free plan 100/day and reset statement — <https://api-sports.io/sports/football>, <https://api-football.com/pricing>
* Quota-usage guidance (read headers, cache, back off) — <https://api-football.com/news/post/how-to-optimize-api-sports-calls-and-quota-usage>

Cloudflare (checked 2026-12-12):

* D1 limits (500 MB/db, 5 GB/account, 50 queries per invocation, single-threaded, 6 connections) — <https://developers.cloudflare.com/d1/platform/limits/>
* D1 transactions and the guarded-`UPDATE` pattern — <https://developers.cloudflare.com/d1/sql-api/sql-statements/>, <https://developers.cloudflare.com/d1/best-practices/query-d1/>
* D1 pricing (5 M rows read/day, 100 k rows written/day) — <https://developers.cloudflare.com/d1/platform/pricing/>
* Durable Objects limits (Free: SQLite only, 5 GB, 100 classes) — <https://developers.cloudflare.com/durable-objects/platform/limits/>
* Durable Objects pricing (100 k requests/day, 100 k rows written/day) — <https://developers.cloudflare.com/durable-objects/platform/pricing/>
* Durable Objects alarms (at-least-once, 6 retries, 15 min) — <https://developers.cloudflare.com/durable-objects/api/alarms/>
* Workers limits (50 subrequests, 10 ms CPU, 100 k req/day, 15 min cron, 6 connections) — <https://developers.cloudflare.com/workers/platform/limits/>
* KV consistency ("not ideal … atomic operations", up to 60 s) — <https://developers.cloudflare.com/kv/concepts/how-kv-works/>
* KV limits (1,000 writes/day, 1 write/s/key) — <https://developers.cloudflare.com/kv/platform/limits/>

Project documents:

* [`matches-audit.md`](./matches-audit.md) — M-09–M-11, M-24–M-29, §4.3.1, §7.2
* [`matches-per-competition-sync-proposal.md`](./matches-per-competition-sync-proposal.md) — success/partial/failed semantics
