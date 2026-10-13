export type FixtureProvider = "api_football" | "football_data";

export type FixtureStatus =
  | "scheduled"
  | "postponed"
  | "cancelled"
  | "suspended"
  | "in_progress"
  | "finished";

export type NormalizedTeam = {
  providerId: string;
  name: string;
  logoUrl: string | null;
};

export type NormalizedFixture = {
  provider: FixtureProvider;
  providerFixtureId: string;
  competitionId: string;
  kickoffAt: string;
  status: FixtureStatus;
  round: string | null;
  homeTeam: NormalizedTeam;
  awayTeam: NormalizedTeam;
};

export type CompetitionSyncResult = {
  competitionId: string;
  provider: FixtureProvider;
  supported: boolean;
  success: boolean;
  fixtures: NormalizedFixture[];
  errorClass?: string;
};

export type MatchSyncPayload = {
  startedAt: string;
  completedAt: string;
  windowFrom: string;
  windowTo: string;
  requestCounts: {
    apiFootball: number;
    footballData: number;
  };
  results: CompetitionSyncResult[];
};

export type PublicFixture = {
  id: string;
  kickoffAt: string;
  status: FixtureStatus;
  round: string | null;
  homeTeam: {
    id: string;
    name: string;
    nameZh: string | null;
    logoUrl: string | null;
  };
  awayTeam: {
    id: string;
    name: string;
    nameZh: string | null;
    logoUrl: string | null;
  };
};

