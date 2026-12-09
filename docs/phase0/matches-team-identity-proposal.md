# Matches team identity: current rules and proposed schema

Status: **proposal only**. No migration or schema change is implemented in
Phase 1A-2A. Anything here needs explicit approval and a copy-database test
before it touches a real environment.

Audit references: M-15, M-16, M-21. Defects: D-02, D-05.

## What the current fix guarantees

1. **Provider ID first.** An incoming team is resolved by
   `(provider, provider_id)`. A known link always wins, even when the display
   name changes.
2. **Single unambiguous name match.** If the provider ID is new and exactly one
   team shares the normalised name, the teams merge. This keeps the
   cross-provider mapping D-02 depends on.
3. **No name-only binding when ambiguous.** If the same provider uses a
   different ID for the name, or several same-name teams exist across
   providers, the incoming team gets a provider-scoped key
   (`<base>#<provider>:<id>`) and its own row. Replays resolve to that row.
4. **No borrowed translations.** Only the base team (or a confirmed merge) may
   take the controlled Chinese name. A provider-scoped duplicate keeps
   `name_zh = NULL` and `translation_status = 'missing'`.
5. **Script-aware normalisation.** Latin accents are folded for matching;
   marks that carry meaning in other scripts are preserved (Japanese voiced
   sound marks, Greek tonos/diaeresis). Keys are never empty.

## Remaining ambiguity

`NormalizedTeam` only carries `providerId`, `name` and `logoUrl`. When two
different clubs share a display name and arrive from different providers, there
is no country or competition evidence to link them. The current rule stores
them separately rather than guessing, but it cannot merge a legitimate pair
either. A one-off duplicate cluster therefore stays duplicated until a human or
a schema-backed identity map resolves it.

## Proposed schema

### 1. Explicit provider identity mapping

```sql
CREATE TABLE team_provider_identities (
  team_id     TEXT NOT NULL REFERENCES teams(team_id),
  provider    TEXT NOT NULL CHECK (provider IN ('api_football','football_data')),
  provider_id TEXT NOT NULL,
  provider_name TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,
  last_seen_at  TEXT NOT NULL,
  PRIMARY KEY (provider, provider_id)
);
CREATE INDEX team_provider_identities_team_idx
  ON team_provider_identities(team_id);
```

* Identity is anchored on `(provider, provider_id)`, not on a display name.
* `provider_name` stores what that provider called the club, so name drift is
  auditable.
* Ingest consults this table before any name-based fallback.

### 2. Country scope on teams

```sql
ALTER TABLE teams ADD COLUMN country_code TEXT;
```

* Source: API-Football `team.country`; football-data area/competition country.
* Replace `teams_canonical_key_unique` with a scope that includes the country,
  for example `UNIQUE(canonical_key, country_code)`, or drop the canonical
  uniqueness once `team_provider_identities` is authoritative.
* Country is the minimum evidence needed to separate same-name clubs from
  different associations (for example Barcelona ECU vs FC Barcelona).

### 3. Optional controlled aliases

A `team_aliases` table (`team_id`, `provider`, `alias`, `source`,
`verified_by`) would let reviewers add a mapping without editing code. Keep it
human-verified; never auto-merge on fuzzy similarity.

## Repair plan for existing duplicates (not executed)

1. **Read-only audit.** Group `teams` by the normalised base name and list
   clusters with more than one row. For each cluster, list fixtures where the
   team appears and provider IDs already attached.
2. **Choose a survivor.** Prefer the row with an `api_football_id` and a
   verified `name_zh`; otherwise the oldest row. Record the decision.
3. **Write the identity map first.** Insert every `(provider, provider_id)`
   into `team_provider_identities` pointing at the survivor. This makes a
   replay resolve to the survivor before any row is moved.
4. **Re-point fixtures.** Update `fixtures.home_team_id` / `away_team_id` to the
   survivor, then run the normal dedup path to collapse fixtures that become
   identical. Re-check `fixtures_distinct_teams_check`.
5. **Delete the duplicate `teams` rows** only after the identity map and
   fixtures are consistent.
6. **Verify** no duplicate provider IDs, no orphan fixtures, stable
   `canonical_key`s and unchanged public API counts. Run the whole thing in a
   transaction on a database copy first.

## Non-goals

* No fuzzy or transliterated matching (`Japan` vs `日本` stays separate unless
  a provider ID or a verified alias links them).
* No automatic merge of youth, reserve or women's sides with the senior team.
* No production migration in Phase 1A-2A.
