import { COMPETITIONS } from "./catalog";
import type { FixtureProvider, FixtureStatus } from "./types";

export type CandidateFixture = {
  competition_id: string;
  home_team_id: string;
  away_team_id: string;
  kickoff_at: string;
  status: FixtureStatus;
  round: string | null;
  api_football_fixture_id: string | null;
  football_data_match_id: string | null;
};

export type IncomingFixture = {
  provider: FixtureProvider;
  competitionId: string;
  homeTeamId: string;
  awayTeamId: string;
  kickoffAt: string;
  status: FixtureStatus;
  round: string | null;
};

/** The identity fields of one fixture, independent of how it was stored. */
export type MatchIdentity = {
  competitionId: string;
  homeTeamId: string;
  awayTeamId: string;
  kickoffAt: string;
  status: FixtureStatus;
  round: string | null;
};

/** Kickoff proximity is only a candidate search window, never proof alone. */
export const FIXTURE_CANDIDATE_WINDOW_MS = 36 * 60 * 60 * 1_000;
/** A postponed match may move further, but only with round/season evidence. */
export const FIXTURE_POSTPONEMENT_WINDOW_MS = 14 * 24 * 60 * 60 * 1_000;

export type RoundIdentity = {
  /** Canonical stage kind. Unknown spellings never match anything. */
  kind: string;
  /** Group letter, only for an explicit "Group A" style round. */
  group: string | null;
  number: number | null;
};

/**
 * Controlled stage vocabulary. Both providers spell the same stage
 * differently, so compatibility is decided by this map — never by substring
 * matching, which would conflate "Final", "Semi-final" and "Quarter-final".
 */
const ROUND_STAGE_KINDS: Readonly<Record<string, string>> = {
  "regular season": "regular_season",
  league: "regular_season",
  matchday: "regular_season",
  round: "regular_season",
  group: "group",
  "group stage": "group_stage",
  "group phase": "group_stage",
  "round of 128": "round_of_128",
  "round of 64": "round_of_64",
  "round of 32": "round_of_32",
  "round of 16": "round_of_16",
  "quarter final": "quarter_final",
  "quarter finals": "quarter_final",
  quarterfinal: "quarter_final",
  quarterfinals: "quarter_final",
  "semi final": "semi_final",
  "semi finals": "semi_final",
  semifinal: "semi_final",
  semifinals: "semi_final",
  final: "final",
  "third place": "third_place",
  "third place play off": "third_place",
  "third place playoff": "third_place",
  playoff: "playoff",
  playoffs: "playoff",
  "play off": "playoff",
  "play offs": "playoff",
  qualification: "qualification",
  "qualification round": "qualification",
  qualifying: "qualification",
  preliminary: "preliminary",
  "preliminary round": "preliminary",
  knockout: "knockout",
  "knockout stage": "knockout",
  "knockout round": "knockout",
};

function cleanRoundText(round: string) {
  return round
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[_\-–—]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Normalise the two providers' round spellings ("Matchday 5",
 * "Regular Season - 5", "REGULAR_SEASON - 5") into a comparable shape.
 *
 * Returns null when the stage is not in the controlled vocabulary or the text
 * is empty. Callers treat null as "not enough evidence" and keep fixtures
 * apart; a stage that is not understood is never merged by name similarity.
 */
export function roundIdentity(round: string | null): RoundIdentity | null {
  if (!round) return null;
  const value = cleanRoundText(round);
  if (!value) return null;

  // Stages that embed a number ("Round of 16") must be matched before the
  // generic trailing-number split.
  const embedded = ROUND_STAGE_KINDS[value];
  if (embedded) return { kind: embedded, group: null, number: null };

  const numbered = value.match(/^(.*?)\s+(\d+)$/);
  const stageText = numbered ? numbered[1].trim() : value;
  const number = numbered ? Number(numbered[2]) : null;
  if (!stageText) return null;

  const group = stageText.match(/^group\s+([a-z])$/);
  if (group) return { kind: "group", group: group[1], number };

  const kind = ROUND_STAGE_KINDS[stageText];
  if (!kind) return null;
  return { kind, group: null, number };
}

/**
 * Kinds that are legitimate without a round number. "Final", "Round of 16"
 * and similar stages name the whole round, so two providers agreeing on the
 * kind is enough evidence. Generic stages ("play-off", "qualification",
 * "preliminary", "knockout") are not complete without a number and are
 * deliberately excluded.
 */
const ROUND_KINDS_WITHOUT_NUMBER = new Set([
  "final",
  "semi_final",
  "quarter_final",
  "round_of_16",
  "round_of_32",
  "round_of_64",
  "round_of_128",
  "third_place",
]);

/**
 * Compatibility is exact on the controlled kind, and each kind must carry the
 * evidence it needs:
 *
 *   * league rounds ("Matchday") need a round number on both sides;
 *   * group rounds need an explicit, equal group letter and a round number;
 *   * a generic "Group Stage" without a group letter never merges;
 *   * complete knockout stages (Final, Semi-final, Round of 16, ...) may omit
 *     a number, but if one side numbers it the other must match;
 *   * generic stages (play-off, qualification, preliminary, knockout) are not
 *     complete without a number and require one on both sides.
 *
 * Anything missing is treated as insufficient evidence and keeps the
 * fixtures apart.
 */
export function roundsAreCompatible(left: RoundIdentity, right: RoundIdentity) {
  if (left.kind !== right.kind) return false;
  if (left.kind === "group" || left.kind === "group_stage") {
    if (!left.group || !right.group || left.group !== right.group) return false;
    if (left.number === null || right.number === null) return false;
    return left.number === right.number;
  }
  if (ROUND_KINDS_WITHOUT_NUMBER.has(left.kind)) {
    if (left.number === null && right.number === null) return true;
    if (left.number === null || right.number === null) return false;
    return left.number === right.number;
  }
  // League rounds and generic stages require a number on both sides.
  if (left.number === null || right.number === null) return false;
  return left.number === right.number;
}

/**
 * Derived season key. Club competitions roll over on 1 July; national-team
 * competitions use the calendar year. The schema has no explicit season
 * column, so this is deliberately conservative: when in doubt the keys differ
 * and the fixtures stay separate. See
 * docs/phase0/matches-fixture-identity-proposal.md.
 */
export function fixtureSeasonKey(competitionId: string, kickoffAt: string) {
  const competition = COMPETITIONS.find((item) => item.id === competitionId);
  const date = new Date(kickoffAt);
  if (Number.isNaN(date.getTime())) return "unknown";
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + 1;
  if (competition?.category === "national_team") return String(year);
  return String(month >= 7 ? year : year - 1);
}

function hasPostponementEvidence(left: MatchIdentity, right: MatchIdentity) {
  return left.status === "postponed" ||
    right.status === "postponed" ||
    left.status === "suspended" ||
    right.status === "suspended";
}

/**
 * True only when two fixture descriptions carry enough shared evidence to be
 * the same match. Kickoff proximity alone is a candidate window, not proof.
 *
 * Requirements:
 *   * same competition and same home/away team identities;
 *   * same derived season and compatible round evidence;
 *   * within 36h, or within 14 days when either side is postponed/suspended.
 *
 * Callers must still reject one-to-many and many-to-many candidate sets; see
 * `isFixtureDeduplicationCandidate` and the batch planning in ingest.
 */
export function fixturesDescribeSameMatch(left: MatchIdentity, right: MatchIdentity) {
  if (
    left.competitionId !== right.competitionId ||
    left.homeTeamId !== right.homeTeamId ||
    left.awayTeamId !== right.awayTeamId
  ) {
    return false;
  }
  if (
    fixtureSeasonKey(left.competitionId, left.kickoffAt) !==
    fixtureSeasonKey(right.competitionId, right.kickoffAt)
  ) {
    return false;
  }
  const leftRound = roundIdentity(left.round);
  const rightRound = roundIdentity(right.round);
  if (!leftRound || !rightRound || !roundsAreCompatible(leftRound, rightRound)) {
    return false;
  }
  const distance = Math.abs(Date.parse(left.kickoffAt) - Date.parse(right.kickoffAt));
  if (distance <= FIXTURE_CANDIDATE_WINDOW_MS) return true;
  return hasPostponementEvidence(left, right) &&
    distance <= FIXTURE_POSTPONEMENT_WINDOW_MS;
}

export function fixtureIdentityFromRow(row: CandidateFixture): MatchIdentity {
  return {
    competitionId: row.competition_id,
    homeTeamId: row.home_team_id,
    awayTeamId: row.away_team_id,
    kickoffAt: row.kickoff_at,
    status: row.status,
    round: row.round,
  };
}

/**
 * True only when an existing, already stored fixture may be the same match as
 * the incoming one. Ingest must additionally prove the pairing is one-to-one
 * within the batch; this function only answers "could these be the same?".
 */
export function isFixtureDeduplicationCandidate(
  existing: CandidateFixture,
  incoming: IncomingFixture,
) {
  if (incoming.provider === "api_football" && existing.api_football_fixture_id) {
    return false;
  }
  if (incoming.provider === "football_data" && existing.football_data_match_id) {
    return false;
  }
  return fixturesDescribeSameMatch(fixtureIdentityFromRow(existing), {
    competitionId: incoming.competitionId,
    homeTeamId: incoming.homeTeamId,
    awayTeamId: incoming.awayTeamId,
    kickoffAt: incoming.kickoffAt,
    status: incoming.status,
    round: incoming.round,
  });
}
