# Matches offline behaviour tests

Phase 1A-1 test foundation for the matches pipeline, extended in Phase 1A-2
when D-02 and D-05 were fixed. Everything here runs offline: Vite's SSR module
runner loads the real TypeScript modules, `node:sqlite` backs a minimal D1 shim
through the same `__SITES_D1_TEST_DATABASE__` hook that `db/index.ts` already
exposes, and `fetch` is replaced with an in-process router. No provider, Sites,
Cloudflare or database request ever leaves the machine.

Audit reference: [`docs/phase0/matches-audit.md`](../../docs/phase0/matches-audit.md).

## Layout

| Path | Purpose |
| --- | --- |
| `support/harness.mjs` | Vite module loader, D1 shim, migrations, `fetch` mock, payload builders. |
| `support/server-only-stub.mjs` | Alias for Next.js' `server-only` marker so worker modules load in plain Node. |
| `behavior/*.test.mjs` | Green tests. These describe behaviour the product already has and run in CI. |
| `defects/*.test.mjs` | Known defects that are still open. Each file asserts the **correct** behaviour, so it is expected to be **red**. |
| `tools/*.test.mjs` | Tests for the reproduction tooling itself (green, runs in CI). |

## Fixed defects

D-02 (M-15/M-21) and D-05 (M-16) were fixed in Phase 1A-2. Their cases moved to
`behavior/` and now run in CI:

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

Eight defects (D-01, D-03, D-04, D-06…D-10) remain open and expected red.

The remaining cross-provider ambiguity (same display name, no shared provider
ID, no country evidence) is documented together with the proposed
`team_provider_identities` / `teams.country_code` schema and the existing
duplicate repair plan in
[`docs/phase0/matches-team-identity-proposal.md`](../../docs/phase0/matches-team-identity-proposal.md).
No migration is implemented here.

## Running

```sh
npm run test:matches:behavior   # green expectations, also part of scripts/check-local.mjs
npm run test:matches:tooling    # classifier unit tests, also part of scripts/check-local.mjs
npm run test:matches:defects    # red expectations, reports REPRODUCED per case
```

A single case can always be run on its own:

```sh
node --test tests/matches/defects/d03-dedup-36h-distinct-rounds.test.mjs
node scripts/check-matches-defects.mjs D-03   # or --list
```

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
* **D-09 is ingest-only (R-03).** The World Cup qualifying case exercises the
  ingest status derivation, not the sidecar → ingest → public API path. M-30
  still needs an end-to-end case.
* The D1 shim is not real D1: it covers the SQL used by ingest, not network
  errors, throttling or a real remote migration.
* No workerd/Wrangler coverage: `cron`, Cloudflare bindings and `wrangler dev`
  are not exercised.
* No page/UI coverage: only `/api/matches`, not `app/matches/**` rendering,
  empty states or M-41 provider attribution.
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
