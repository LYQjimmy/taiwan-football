import type { Metadata } from "next";
import { COMPETITIONS } from "./matches/catalog";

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
  "/transfer-news",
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
