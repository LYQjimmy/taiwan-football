import type { QuotaSettlementEnvelopeShape } from "./quota-contract";

export type FixtureProvider = "api_football" | "football_data";

export type MatchReadState = "ready" | "disabled" | "error";

export const FOOTBALL_DATA_ATTRIBUTION =
  "Football data provided by the Football-Data.org API";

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
  /**
   * Stable per-run id. Required once governance is enabled; Ingest derives the
   * whole-payload settlement digest from this plus the canonical envelopes.
   */
  runId?: string;
  /**
   * One settlement envelope per claimed phase. Required and non-empty once
   * governance is enabled (G-02) — a missing array is never an ungoverned
   * ingest.
   */
  quota?: QuotaSettlementEnvelopeShape[];
  /** Audit tags such as `quota_observation_degraded`; never used for control. */
  tags?: string[];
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

export type PublicFixtureCompetition = {
  id: string;
  slug: string;
  shortName: string;
  name: string;
  nameZh: string;
  category: "domestic_league" | "uefa_club" | "national_team";
};

export type PublicOverviewFixture = PublicFixture & {
  competition: PublicFixtureCompetition;
};

export type PublicTeamSummary = {
  id: string | null;
  canonicalKey: string;
  name: string;
  nameZh: string | null;
  upcomingCount: number;
  competitionSlugs: string[];
  source: "database" | "catalog";
};

