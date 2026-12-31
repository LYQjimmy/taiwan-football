import type { Metadata } from "next";
import { COMPETITIONS } from "./matches/catalog";
import type { FixtureStatus } from "./matches/types";

const FALLBACK_SITE_URL =
  "https://football-competition-guide-tw.jimmy484002.chatgpt.site";

export const SITE_NAME = "FOOTBALL 101";
export const SITE_DESCRIPTION =
  "從歐洲五大聯賽、國內盃賽到 UEFA 歐洲賽事，快速理解職業足球的競賽架構。";
export const HOME_DESCRIPTION =
  "以繁體中文介紹職業足球的聯賽、盃賽、歐洲賽事、積分與晉級規則，協助新球迷快速理解足球賽制。";
export const LEAGUES_DESCRIPTION =
  "認識英超、西甲、德甲、義甲與法甲的聯賽特色，以及各聯賽具代表性的足球俱樂部與球星。";

export const INDEXABLE_ROUTES = [
  "/",
  "/leagues",
  "/matches",
  ...COMPETITIONS.map((competition) => `/matches/${competition.slug}`),
  "/about",
] as const;

export const CRAWLER_BLOCKED_PATHS = [
  "/admin",
  "/api",
  "/login",
  "/register",
  "/preview",
  "/draft",
  "/test",
  "/signin-with-chatgpt",
  "/signout-with-chatgpt",
  "/callback",
] as const;

function normalizeSiteUrl(value: string | undefined): string {
  const candidate = value?.trim() || FALLBACK_SITE_URL;

  try {
    const url = new URL(candidate);
    const localHosts = new Set(["localhost", "127.0.0.1", "::1"]);

    if (url.protocol !== "https:" || localHosts.has(url.hostname)) {
      return FALLBACK_SITE_URL;
    }

    return url.origin;
  } catch {
    return FALLBACK_SITE_URL;
  }
}

export const SITE_URL = normalizeSiteUrl(process.env.NEXT_PUBLIC_SITE_URL);

export function absoluteUrl(pathname = "/"): string {
  const cleanPath = pathname === "/" ? "/" : `/${pathname.replace(/^\/+|\/+$/g, "")}`;
  return new URL(cleanPath, `${SITE_URL}/`).toString();
}

export function isIndexableEnvironment(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const vercelEnvironment = env.VERCEL_ENV ?? env.VERCEL_TARGET_ENV;

  if (vercelEnvironment) {
    return vercelEnvironment === "production";
  }

  if (env.VERCEL === "1") {
    return false;
  }

  if (env.NODE_ENV === "development" || env.NODE_ENV === "test") {
    return false;
  }

  // Non-Vercel production runtimes (including the repository's current
  // Cloudflare-compatible worker output) may not expose NODE_ENV at request
  // time. Preview safety is handled above by Vercel's explicit environment.
  return true;
}

export function getRobotsMetadata(
  indexable = isIndexableEnvironment(),
): Metadata["robots"] {
  if (!indexable) {
    return {
      index: false,
      follow: false,
      nocache: true,
      googleBot: {
        index: false,
        follow: false,
        noimageindex: true,
      },
    };
  }

  return {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      "max-image-preview": "large",
      "max-snippet": -1,
      "max-video-preview": -1,
    },
  };
}

export function defaultOgImage(alt: string) {
  return {
    url: absoluteUrl("/og.png"),
    width: 1733,
    height: 910,
    alt,
  };
}

export type SportsEventJsonLdInput = {
  id: string;
  kickoffAt: string;
  status: FixtureStatus;
  homeTeamName: string;
  awayTeamName: string;
  competitionNameZh: string;
  competitionShortName: string;
  competitionSlug: string;
  pagePath?: string;
};

const SCHEMA_EVENT_STATUS: Record<FixtureStatus, string> = {
  scheduled: "https://schema.org/EventScheduled",
  in_progress: "https://schema.org/EventScheduled",
  finished: "https://schema.org/EventScheduled",
  postponed: "https://schema.org/EventPostponed",
  cancelled: "https://schema.org/EventCancelled",
  suspended: "https://schema.org/EventRescheduled",
};

/**
 * Builds a valid Schema.org `SportsEvent` JSON-LD node for a match fixture.
 */
export function buildSportsEventJsonLd(
  fixture: SportsEventJsonLdInput,
): Record<string, unknown> {
  const startMs = Date.parse(fixture.kickoffAt);
  const endIso = Number.isFinite(startMs)
    ? new Date(startMs + 2 * 60 * 60 * 1_000).toISOString()
    : fixture.kickoffAt;
  const pageUrl = absoluteUrl(
    fixture.pagePath ?? `/matches/${fixture.competitionSlug}`,
  );

  return {
    "@type": "SportsEvent",
    name: `${fixture.homeTeamName} vs ${fixture.awayTeamName}（${fixture.competitionShortName}）`,
    sport: "Football",
    startDate: fixture.kickoffAt,
    endDate: endIso,
    eventStatus: SCHEMA_EVENT_STATUS[fixture.status] ?? "https://schema.org/EventScheduled",
    eventAttendanceMode: "https://schema.org/OfflineEventAttendanceMode",
    url: pageUrl,
    homeTeam: {
      "@type": "SportsTeam",
      name: fixture.homeTeamName,
    },
    awayTeam: {
      "@type": "SportsTeam",
      name: fixture.awayTeamName,
    },
    competitor: [
      { "@type": "SportsTeam", name: fixture.homeTeamName },
      { "@type": "SportsTeam", name: fixture.awayTeamName },
    ],
    organizer: {
      "@type": "SportsOrganization",
      name: fixture.competitionNameZh,
    },
  };
}

/**
 * Builds a standalone Schema.org `SportsEvent` JSON-LD document for a single
 * fixture detail page (`/matches/[competition]/[fixtureId]`).
 */
export function buildSingleSportsEventJsonLd(
  fixture: SportsEventJsonLdInput,
): Record<string, unknown> {
  const detailPath =
    fixture.pagePath ?? `/matches/${fixture.competitionSlug}/${fixture.id}`;
  return {
    "@context": "https://schema.org",
    ...buildSportsEventJsonLd({ ...fixture, pagePath: detailPath }),
    inLanguage: "zh-Hant-TW",
    image: [absoluteUrl("/og.png")],
  };
}

/**
 * Wraps up to `maxItems` fixtures in a Schema.org `ItemList` of `SportsEvent`
 * entries so search engines can index upcoming schedules cleanly.
 */
export function buildSportsEventListJsonLd(
  fixtures: readonly SportsEventJsonLdInput[],
  pagePath: string,
  listName: string,
  maxItems = 20,
): Record<string, unknown> | null {
  const sliced = fixtures.slice(0, maxItems);
  if (sliced.length === 0) return null;
  return {
    "@context": "https://schema.org",
    "@type": "ItemList",
    name: listName,
    url: absoluteUrl(pagePath),
    numberOfItems: sliced.length,
    itemListElement: sliced.map((fixture, index) => ({
      "@type": "ListItem",
      position: index + 1,
      item: buildSportsEventJsonLd(fixture),
    })),
  };
}

export function buildNewsArticleJsonLd(input: {
  id: string;
  title: string;
  summary: string;
  publishedAt: string;
  updatedAt: string;
  sourceNames: readonly string[];
}): Record<string, unknown> {
  const url = absoluteUrl(`/transfer-news/${input.id}`);
  return {
    "@context": "https://schema.org",
    "@type": "NewsArticle",
    headline: input.title,
    description: input.summary,
    datePublished: input.publishedAt,
    dateModified: input.updatedAt,
    inLanguage: "zh-Hant-TW",
    mainEntityOfPage: {
      "@type": "WebPage",
      "@id": url,
    },
    url,
    image: [absoluteUrl("/og.png")],
    publisher: {
      "@type": "Organization",
      name: SITE_NAME,
      url: absoluteUrl("/"),
    },
    ...(input.sourceNames.length > 0
      ? {
          author: input.sourceNames.map((name) => ({
            "@type": "Organization",
            name,
          })),
        }
      : {}),
  };
}

export function buildGuideArticleJsonLd(input: {
  slug: string;
  title: string;
  summary: string;
  publishedAt: string;
  updatedAt: string;
  tags: readonly string[];
}): Record<string, unknown> {
  const url = absoluteUrl(`/guides/${input.slug}`);
  return {
    "@context": "https://schema.org",
    "@type": "Article",
    headline: input.title,
    description: input.summary,
    datePublished: input.publishedAt,
    dateModified: input.updatedAt,
    inLanguage: "zh-Hant-TW",
    keywords: input.tags.join(", "),
    mainEntityOfPage: {
      "@type": "WebPage",
      "@id": url,
    },
    url,
    image: [absoluteUrl("/og.png")],
    publisher: {
      "@type": "Organization",
      name: SITE_NAME,
      url: absoluteUrl("/"),
    },
  };
}
