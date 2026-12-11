// R-01: `competitions.updated_at` is written by two different producers.
//
//   * migration `0002` seeds it with SQLite's `CURRENT_TIMESTAMP`
//     (`YYYY-MM-DD HH:MM:SS`, a space between date and time);
//   * every ingest writes the payload's `completedAt`, an ISO 8601 string
//     (`YYYY-MM-DDTHH:MM:SS.sssZ`, a `T` between date and time).
//
// Comparing those strings directly is wrong: `"T"` (0x54) sorts after `" "`
// (0x20), so an *earlier* ISO timestamp on the same day looks newer than a
// later SQLite timestamp (and any ISO value looks newer than any seed value).
// The comparison must normalise both formats first. These cases cover the
// mixed-format trap, an older batch, a newer batch and an equal instant.
import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import {
  startHarness,
  syncPayload,
  syncResult,
  withDatabase,
} from "../support/harness.mjs";

let harness;

before(async () => {
  harness = await startHarness(["ingest"]);
});

after(async () => {
  await harness?.close();
});

const COMPETITION_ID = "cmp_laliga";

async function ingestAt(completedAt) {
  await harness.modules.ingest.ingestMatchSync(syncPayload({
    startedAt: completedAt,
    completedAt,
    windowFrom: "2026-08-17",
    windowTo: "2027-01-11",
    results: [
      syncResult({
        competitionId: COMPETITION_ID,
        provider: "api_football",
        fixtures: [],
      }),
    ],
  }));
}

function readUpdatedAt(sqlite) {
  return sqlite.prepare(
    "SELECT updated_at FROM competitions WHERE competition_id = ?",
  ).get(COMPETITION_ID).updated_at;
}

function writeUpdatedAt(sqlite, value) {
  sqlite.prepare(
    "UPDATE competitions SET updated_at = ? WHERE competition_id = ?",
  ).run(value, COMPETITION_ID);
}

test("a seeded CURRENT_TIMESTAMP value is not moved backwards by an older ISO batch", async () => {
  await withDatabase(async ({ sqlite }) => {
    // Migration seeds `updated_at` with SQLite's format at migration time.
    const before = readUpdatedAt(sqlite);
    assert.match(before, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);

    await ingestAt("2026-09-01T00:00:00.000Z");
    assert.equal(readUpdatedAt(sqlite), before);
  });
});

test("an earlier ISO time never beats a later SQLite time on the same day", async () => {
  await withDatabase(async ({ sqlite }) => {
    writeUpdatedAt(sqlite, "2026-09-01 12:00:00");
    // 06:00Z is earlier than 12:00Z, but "T" sorts after " ".
    await ingestAt("2026-09-01T06:00:00.000Z");
    assert.equal(readUpdatedAt(sqlite), "2026-09-01 12:00:00");
  });
});

test("an older ISO batch cannot lower a newer ISO value", async () => {
  await withDatabase(async ({ sqlite }) => {
    writeUpdatedAt(sqlite, "2026-09-02T00:00:00.000Z");
    await ingestAt("2026-09-01T00:00:00.000Z");
    assert.equal(readUpdatedAt(sqlite), "2026-09-02T00:00:00.000Z");
  });
});

test("a newer ISO batch advances an older SQLite value", async () => {
  await withDatabase(async ({ sqlite }) => {
    writeUpdatedAt(sqlite, "2026-09-01 00:00:00");
    await ingestAt("2026-09-02T00:00:00.000Z");
    assert.equal(readUpdatedAt(sqlite), "2026-09-02T00:00:00.000Z");
  });
});

test("the same instant in a different format keeps the stored representation", async () => {
  await withDatabase(async ({ sqlite }) => {
    writeUpdatedAt(sqlite, "2026-09-01 00:00:00");
    await ingestAt("2026-09-01T00:00:00.000Z");
    assert.equal(readUpdatedAt(sqlite), "2026-09-01 00:00:00");
  });
});

test("a newer ISO batch advances a seeded CURRENT_TIMESTAMP value", async () => {
  await withDatabase(async ({ sqlite }) => {
    const before = readUpdatedAt(sqlite);
    await ingestAt("2099-01-01T00:00:00.000Z");
    assert.equal(readUpdatedAt(sqlite), "2099-01-01T00:00:00.000Z");
    assert.notEqual(readUpdatedAt(sqlite), before);
  });
});
