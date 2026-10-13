import type { FixtureProvider } from "./types";

type CandidateFixture = {
  competition_id: string;
  home_team_id: string;
  away_team_id: string;
  kickoff_at: string;
  api_football_fixture_id: string | null;
  football_data_match_id: string | null;
};

export function isFixtureDeduplicationCandidate(
  existing: CandidateFixture,
  incoming: {
    provider: FixtureProvider;
    competitionId: string;
    homeTeamId: string;
    awayTeamId: string;
    kickoffAt: string;
  },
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
  const distance = Math.abs(
    Date.parse(existing.kickoff_at) - Date.parse(incoming.kickoffAt),
  );
  return distance <= 36 * 60 * 60 * 1_000;
}

