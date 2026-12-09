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

/** Kickoff proximity is only a candidate search window, never proof alone. */
export const FIXTURE_CANDIDATE_WINDOW_MS = 36 * 60 * 60 * 1_000;
/** A postponed match may move further, but only with round/season evidence. */
export const FIXTURE_POSTPONEMENT_WINDOW_MS = 14 * 24 * 60 * 60 * 1_000;

export type RoundIdentity = {
  stage: string;
  number: number | null;
};

/**
 * Normalise the two providers' round spellings ("Matchday 5",
 * "Regular Season - 5", "REGULAR_SEASON - 5") into a comparable shape.
 */
export function roundIdentity(round: string | null): RoundIdentity | null {
  if (!round) return null;
  const value = round
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[_\-–—]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!value) return null;
  const numbered = value.match(/^(.*?)\s+(\d+)$/);
  let stage = numbered ? numbered[1].trim() : value;
  const number = numbered ? Number(numbered[2]) : null;
  // "Matchday 5" and "Regular Season - 5" describe the same league round.
  if (stage === "matchday" || stage === "round") stage = "regular season";
  return { stage, number };
}

export function roundsAreCompatible(left: RoundIdentity, right: RoundIdentity) {
  const sameStage =
    left.stage === right.stage ||
    left.stage.includes(right.stage) ||
    right.stage.includes(left.stage);
  if (!sameStage) return false;
  // If both providers name a number, it must be the same round. A generic
  // stage without a number (for example football-data's bare stage) is allowed
  // to match the same stage with a number.
  if (left.number !== null && right.number !== null) return left.number === right.number;
  return true;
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

function hasPostponementEvidence(existing: CandidateFixture, incoming: IncomingFixture) {
  return existing.status === "postponed" ||
    incoming.status === "postponed" ||
    existing.status === "suspended" ||
    incoming.status === "suspended";
}

/**
 * True only when an existing fixture may be the same match as the incoming
 * one. Callers must pass every candidate through this function and merge only
 * when exactly one candidate matches; several matches are ambiguous.
 *
 * Requirements:
 *   * same competition, same home/away team identities;
 *   * the incoming provider must not already be bound to that row;
 *   * same derived season and compatible round evidence;
 *   * within 36h, or within 14 days when either side is postponed/suspended.
 */
export function isFixtureDeduplicationCandidate(
  existing: CandidateFixture,
  incoming: IncomingFixture,
) {
  if (
    existing.competition_id !== incoming.competitionId ||
    existing.home_team_id !== incoming.homeTeamId ||
    existing.away_team_id !== incoming.awayTeamId
  ) {
    return false;
  }
  if (incoming.provider === "api_football" && existing.api_football_fixture_id) {
    return false;
  }
  if (incoming.provider === "football_data" && existing.football_data_match_id) {
    return false;
  }
  if (
    fixtureSeasonKey(existing.competition_id, existing.kickoff_at) !==
    fixtureSeasonKey(incoming.competitionId, incoming.kickoffAt)
  ) {
    return false;
  }
  const existingRound = roundIdentity(existing.round);
  const incomingRound = roundIdentity(incoming.round);
  if (
    !existingRound ||
    !incomingRound ||
    !roundsAreCompatible(existingRound, incomingRound)
  ) {
    return false;
  }
  const distance = Math.abs(
    Date.parse(existing.kickoff_at) - Date.parse(incoming.kickoffAt),
  );
  if (distance <= FIXTURE_CANDIDATE_WINDOW_MS) return true;
  return hasPostponementEvidence(existing, incoming) &&
    distance <= FIXTURE_POSTPONEMENT_WINDOW_MS;
}
