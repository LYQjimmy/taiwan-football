# Phase 1A-6b-1 — quota ledger core status

Branch: `feature/matches-p1a6b1`, merged with the `development` baseline at
`30342aa` (PR #18 / Phase 1B-3) before this review round.
Scope: **ledger, reservations and leases only**. The claim endpoint, ingest
settlement and sidecar preflight are 1A-6b-2 and are **not** integrated here.

## What was added

- `drizzle/0005_match_quota_ledger.sql` — additive `quota_ledger`,
  `quota_reservations` and `quota_ledger_assertions` tables, indexes, checks and
  the `quota_reservations_apply_settlement` trigger (G-01). `0000`–`0004` are
  untouched.
- `db/schema.ts` — `quotaLedger`, `quotaReservations` and
  `quotaLedgerAssertions` Drizzle definitions.
- `drizzle/meta/0005_snapshot.json` and `_journal.json` entry.
- `lib/matches/quota.server.ts` — policy resolution, observation conversion,
  deterministic ids/digests, lease fencing, two-phase claim, settlement/replay,
  reconciliation and fail-closed errors (Mode A only).
- `tests/matches/behavior/quota-ledger.test.mjs` — 79 local tests against
  isolated `node:sqlite`, a fake clock and no provider calls.
- `tests/matches/support/harness.mjs` — `quota` module, `LEDGER_MIGRATIONS`,
  optional migration list, D1 `batch()`/`run()` fidelity for
  `SELECT`/`RETURNING` results, and one-shot `beforeBatch`/`beforeStatement`
  hooks for deterministic interleaving tests.

No production policy is enabled: `100/day` and `60/20/10/10` appear only as test
fixtures. No deploy, remote migration, cron change or provider request was made.

## Acceptance matrix

`Pass` means the case is implemented in this round and asserted by a local test.
`Deferred` means the case structurally requires the 1A-6b-2 sidecar/ingest
pipeline and is **not** reported as passing. No case is `Fail` in the ledger
scope.

| ID | Status | Evidence or reason |
| --- | --- | --- |
| Q-01 | Pass | Claim 20 with 20 available grants and reserves 20 |
| Q-02 | Pass | Claim 21 with 20 available is denied, `reserved` unchanged |
| Q-03 | Pass | Two claims of 20 against 30 grant exactly one |
| Q-04 | Pass | Same-id replay returns the grant and debits once |
| Q-05 | Pass | Same id with a different `requested` is `reservation_conflict` |
| Q-06 | Pass | Different purpose is 409; a past/future day is a `quota_day_boundary` stop (R-01); a different provider fails closed as `quota_not_applicable` |
| Q-07 | Pass | Different owner cannot claim or settle the same id |
| Q-08 | Pass | Lost-response retry returns the original grant |
| Q-09 | Pass | A later run with a new id grants after the old lease lapses; the same owner cannot mint a second envelope |
| Q-10 | Pass | A denied claim is re-evaluated after budget frees up through a valid higher limit |
| Q-11 | Pass | Another owner holding the lease gets `sync_in_progress` |
| Q-12 | Pass | A refused claim releases the lease unless the owner still has an open envelope: a denied claim B keeps it (R-05/R-07) while the catalog envelope is open |
| Q-13 | Pass | `consumed < requested` returns the unused units |
| Q-14 | Pass | Same-payload replay under a live lease is a no-op |
| Q-15 | Pass | `consumed > requested` applies nothing |
| Q-16 | Pass | A different owner token cannot settle |
| Q-17 | Pass | Payload day mismatch is `day_mismatch` |
| Q-18 | Pass | No settlement stays reserved on its own day |
| Q-19 | Pass | Lease expiry never releases reserved units |
| Q-20 | Pass | An interrupted owner's envelope is unsettleable after takeover |
| Q-21 | Pass | Midnight does not transfer an open reservation |
| Q-22 | Pass | Reconciliation is idempotent and never credits `reserved` |
| Q-23 | Pass | Purpose counters sum to `used`/`reserved` after settlement |
| Q-24 | Pass | `/status` `current = 12` stores `provider_used = 12` |
| Q-25 | Pass | Header remaining 40 of 100 stores `provider_used = 60` |
| Q-26 | Pass | Provider surplus becomes `external_upper` and blocks claims |
| Q-27 | Pass | A provider count below our `used` never rewinds `used` |
| Q-28 | Pass | Effective availability is `min(ledger, provider)` |
| Q-29 | Pass | A limit drop sets `overcommitted = 1` and leaves live reservations |
| Q-30 | Pass | A limit rise re-opens capacity without rewriting history |
| Q-31 | Pass | A UTC rollover starts a clean row and keeps the old day |
| Q-32 | Pass | A stale observation changes no field |
| Q-33 | Pass | An observation attributed to the wrong UTC day is `day_mismatch` (R-04) |
| Q-34 | Pass | `counter_mismatch` denies claims |
| Q-35 | Pass | The first claim creates the day row and grants |
| Q-36 | Deferred | Sidecar preflight: `/status` unreachable with no same-day row |
| Q-37 | Deferred | Sidecar run tagging: `quota_observation_degraded` |
| Q-38 | Deferred | Sidecar/ingest: claim B denial suppresses every fixture call |
| Q-39 | Deferred | Sidecar: double-season plan reduction in Mode A |
| Q-40 | Pass | Mode B is rejected as `mode_not_implemented` |
| Q-41 | Pass | The full plan is recorded before claim B and never rewritten |
| Q-42 | Deferred | Sidecar: 50-subrequest budget guard |
| Q-43 | Deferred | Sidecar: 7 s global pacing |
| Q-44 | Deferred | Sidecar: per-minute header wait |
| Q-45 | Deferred | Sidecar pacing path; the ledger-level claim refusal for `football_data` is asserted |
| Q-46 | Pass | API-Football with no known limit is `quota_unknown` |
| Q-47 | Deferred | Sidecar: football-data per-minute pacing |
| Q-48 | Deferred | Ingest/reporting: `competition_sync_state` for an unattempted item |
| Q-49 | Deferred | Ingest/reporting: `fixture_sync_runs.status` |
| Q-50 | Deferred | Sidecar: 429 mid-run classification |
| Q-51 | Pass | Two envelopes settle in one call, once each |
| Q-52 | Pass | Claim B replayed after settlement is `reservation_closed` |
| Q-53 | Pass | Unique `(owner_token, phase)` refuses a second fixtures envelope |
| Q-54 | Pass | A retry without an id derives the same deterministic reservation |
| Q-55 | Pass | `/status` keeps `provider_used = 12` and `remaining = 88` |
| Q-56 | Pass | Header `provider_used = 60`, `external_upper = 60` at `used = 0` |
| Q-57 | Pass | An old owner cannot re-acquire its own expired lease |
| Q-58 | Pass | An old owner cannot settle after a takeover (`lease_lost`) |
| Q-59 | Pass | A denied claim B keeps the lease and A still settles |
| Q-60 | Pass | Same-epoch replay applies no counter twice |
| Q-61 | Pass | Replay after expiry is `lease_lost`; row stays settled |
| Q-62 | Pass | An item outside the plan is `plan_mismatch` |
| Q-63 | Pass | A non-prefix subset is `plan_mismatch` |
| Q-64 | Pass | `consumed` must equal the reported item count |
| Q-65 | Deferred | Sidecar: catalog season/window overlap |
| Q-66 | Deferred | Sidecar: `catalog_incomplete` classification |
| Q-67 | Deferred | Sidecar: empty required plan run |
| Q-68 | Pass | Caps are per purpose and never borrow from each other |
| Q-69 | Pass | Caps plus buffer above the limit fail preflight with `cap_invalid` |
| Q-70 | Pass | A latest observation with no room denies the claim |
| Q-71 | Pass | A newer observation re-opens capacity only |
| Q-72 | Pass | A stale observation leaves `overcommitted` unchanged |
| Q-73 | Pass | Expiry never refunds and the next day starts clean |
| Q-74 | Pass | Day-D settlement after midnight stays on day D |

Totals: **59 Pass, 0 Fail, 15 Deferred** (74 cases).

### Review round (R-01–R-06)

Six security gaps from the PR #19 reviews are closed with explicit tests. They
add assertions to existing cases rather than new rows in the matrix. R-05 and R-06
were reproduced as failing tests first (the counterexamples below are the actual
pre-fix results) and then fixed.

| Gap | Test | Assertion |
| --- | --- | --- |
| R-01 quota-day attribution | `R-01: a claim for a past or future UTC day is refused`; `R-01: a run crossing midnight claims on the new day and settles the old one` | A claim may only mint a reservation for the current UTC day (`quota_day_boundary`, HTTP 200) and writes no row; an envelope claimed at 23:59 still settles on day D after midnight, while the new day starts its own row |
| R-02 stale-owner takeover | `R-02: a fixtures claim requires the open catalog envelope of the same run`; `R-02: A expires, B takes over, B expires, A still cannot claim another phase` | Phase B needs a `reserved`, `debited = 1` catalog envelope with the same owner/epoch/day/purpose (`phase_mismatch`, 409); A → B → B-expiry → A cannot claim again (`lease_lost`) and A's stale envelope stays unsettleable |
| R-03 read/batch race | `R-03: the settlement idempotency key is runId + digest + live epoch`; `R-03: a takeover between the pre-flight read and the batch applies nothing` | The whole set must end settled with the live epoch, this `runId` and this digest inside the transaction (assertion table); a takeover forced with `beforeBatch` rolls the entire set back (`lease_lost`); same digest + different `runId` is `run_conflict`; a replay needs both |
| R-04 invalid observations | `R-04: contradictory daily headers are unusable instead of clamped`; `R-04: an observation whose used exceeds its limit is rejected`; `R-04: a newer same-day counter regression is refused and re-opens nothing`; `R-04: a limit decrease overcommits, a limit increase legitimately re-opens` | `remaining > limit` yields `null`; `used > limit` is `observation_invalid`; wrong-day attribution is `day_mismatch`; a newer lower counter is refused; only a real limit rise clears `overcommitted` |
| R-05 unpaired claim holds no lease | `R-05: an unpaired fixtures claim cannot keep a lease`; `R-05: a denied claim B keeps the lease while the catalog envelope is open` | Reproduced: a `phase_mismatch` fixtures claim left `owner-a`'s lease rows `00:01–00:21` and fenced out every other owner. Fixed by releasing the lease whenever the owner has **no open envelope**. The R-07 behaviour is preserved: a denied claim B keeps the lease while the catalog envelope is still open, and settlement releases it |
| R-06 replay trust boundary | `R-06: a settled replay must reproduce the recorded plan and envelope`; `R-06: a settled catalog replay must not smuggle in a plan` | Reproduced: replays with the same `runId`/digest/`consumed` but a changed `planDigest`, `reportedItems` or `providerRemainingAfter` returned `ok: true`. Fixed by validating the recorded envelope on replay: plan digest, ordered prefix of the stored plan, consumed count and the recorded provider remainder (`plan_mismatch` / `consumed_mismatch` / `run_conflict`), and a settled catalog replay may not carry a plan. The caller-supplied digest is an idempotency key, not proof of payload identity |

Migration `0005` also has a metadata test: the snapshot must carry both ledger
tables and the assertion guard, and the hand-written trigger must still be the
only one in the file, so a later `drizzle-kit generate` cannot silently recreate
the table and drop the trigger.

### Recorded 1A-6b-2 acceptance conditions

The governance design records four binding conditions for the sidecar/ingest
round (G-04–G-07); they are **not** implemented here:

- an anomalous quota observation is never downgraded to a network failure and
  allowed through;
- Ingest computes the canonical digest itself instead of trusting a supplied
  value;
- every fetch reads a live trusted clock (quota day, lease deadline, pacing,
  `observed_at`);
- the final run / competition-state / ledger batch is atomic and guarded as one
  transaction.

## G-01–G-03

- **G-01** — the settlement trigger aborts the batch if the ledger row is
  missing, so `state = 'settled'` cannot commit without `ledger_applied_at`;
  a single in-batch `INSERT … WHERE EXISTS` assertion additionally aborts the
  whole set unless every envelope ended settled with the live epoch, this
  `runId` and this digest; guarded mutations are checked from batch results, and
  a zero-row transition is reported as an error without recording spent quota.
- **G-02** — settlement idempotency is keyed by `runId` **and** payload digest at
  the reservation level; the same pair replays, the same digest for a different
  `runId` is `run_conflict`. A replay is accepted only when it also reproduces
  the recorded envelope fields (R-06), because the digest is supplied by the
  caller and is an idempotency key, not proof of payload identity. This is the
  Ledger's own replay rule; replaying an Ingest *response* is a 1A-6b-2 concern,
  where G-05 requires Ingest to compute the canonical digest itself.
- **G-03** — an expired lease blocks further claims and settlements and refunds
  nothing; a take-over also fences the old owner's envelope out of its second
  phase. Global pacing, the football-data-only path and per-fetch guards are
  sidecar behaviour and deferred to 1A-6b-2.

## Validation

- `node --test tests/matches/behavior/quota-ledger.test.mjs` — 79 tests pass.
- `node scripts/check-local.mjs` — all steps green: existing tests 305 pass /
  1 skip (Phase 1B-3 baseline preserved), matches behaviour 227 pass, tooling
  25 pass (557 pass, 1 skip in total; the previous 553 cases are unchanged).
- `npx tsc --noEmit --incremental false` — clean.
- A green local/mock run is **not** production acceptance.

