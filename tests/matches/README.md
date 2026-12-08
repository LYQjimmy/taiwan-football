# Matches offline behaviour tests

Phase 1A-1 test foundation for the matches pipeline. Everything here runs
offline: Vite's SSR module runner loads the real TypeScript modules,
`node:sqlite` backs a minimal D1 shim through the same
`__SITES_D1_TEST_DATABASE__` hook that `db/index.ts` already exposes, and
`fetch` is replaced with an in-process router. No provider, Sites, Cloudflare or
database request ever leaves the machine.

Audit reference: [`docs/phase0/matches-audit.md`](../../docs/phase0/matches-audit.md).

## Layout

| Path | Purpose |
| --- | --- |
| `support/harness.mjs` | Vite module loader, D1 shim, migrations, `fetch` mock, payload builders. |
| `support/server-only-stub.mjs` | Alias for Next.js' `server-only` marker so worker modules load in plain Node. |
| `behavior/*.test.mjs` | Green tests. These describe behaviour the product already has and run in CI. |
| `defects/*.test.mjs` | Known defects. Each file asserts the **correct** behaviour, so it is expected to be **red** today. |

## Running

```sh
npm run test:matches:behavior   # green expectations, also part of scripts/check-local.mjs
npm run test:matches:defects    # red expectations, reports REPRODUCED per case
```

A single case can always be run on its own:

```sh
node --test tests/matches/defects/d03-dedup-36h-distinct-rounds.test.mjs
node scripts/check-matches-defects.mjs D-03
```

`scripts/check-matches-defects.mjs` treats a case as reproduced only when the
file runs exactly one test, that test fails, and nothing passes or is skipped.
An unexpected pass, a crash, or an empty run is reported as an error and exits
non-zero — it never counts as "reproduced".

## Conventions

* Assert observable behaviour (HTTP status, headers, stored rows, payload
  results) rather than source text.
* Never weaken an assertion, never `skip`, and never add a fake timer or mock
  just to turn a red defect green.
* When a defect is fixed, move its file from `defects/` to `behavior/`, keep the
  assertion, add it to the `matches-behavior-tests` step in
  `scripts/check-local.mjs`, and remove the entry from
  `scripts/check-matches-defects.mjs`.
* The D1 shim mirrors D1 closely enough for ingest paths (foreign keys on,
  atomic batches, `prepare/bind/all/first/run/batch/exec`). It is not a
  substitute for a real D1 run.
