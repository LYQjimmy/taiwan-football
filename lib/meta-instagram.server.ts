import "server-only";

const GRAPH_API_ORIGIN = "https://graph.facebook.com";
const REQUEST_TIMEOUT_MS = 8_000;
const POSTS_PER_SOURCE = 12;

export const INSTAGRAM_SOURCES = ["fabriziorom", "433"] as const;

export type InstagramSource = (typeof INSTAGRAM_SOURCES)[number];

export type PublicInstagramPost = {
  source: InstagramSource;
  id: string;
  caption: string | null;
  media_type: string;
  permalink: string;
  timestamp: string;
};

type MetaRuntimeEnvironment = {
  META_PAGE_ACCESS_TOKEN?: unknown;
  META_IG_BUSINESS_ACCOUNT_ID?: unknown;
  META_GRAPH_API_VERSION?: unknown;
};

type MetaConfiguration = {
  pageAccessToken: string;
  instagramBusinessAccountId: string;
  graphApiVersion: string;
};

type MetaMedia = {
  id?: unknown;
  caption?: unknown;
  media_type?: unknown;
  permalink?: unknown;
  timestamp?: unknown;
};

type MetaBusinessDiscoveryResponse = {
  business_discovery?: {
    media?: {
      data?: unknown;
      paging?: {
        cursors?: { after?: unknown };
      };
    };
  };
};

export type InstagramSourcePage = {
  source: InstagramSource;
  posts: PublicInstagramPost[];
  nextCursor: string | null;
};

export class MetaInstagramConfigurationError extends Error {
  constructor() {
    super("Meta Instagram runtime configuration is unavailable");
    this.name = "MetaInstagramConfigurationError";
  }
}

class MetaInstagramUpstreamError extends Error {
  constructor(reason: "timeout" | "request_failed" | "invalid_response") {
    super(`Meta Instagram upstream ${reason}`);
    this.name = "MetaInstagramUpstreamError";
  }
}

function requiredRuntimeString(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new MetaInstagramConfigurationError();
  }

  return value.trim();
}

async function readRuntimeEnvironment(): Promise<MetaRuntimeEnvironment> {
  try {
    const { env } = await import("cloudflare:workers");
    return env as MetaRuntimeEnvironment;
  } catch {
    return process.env as MetaRuntimeEnvironment;
  }
}

async function readMetaConfiguration(): Promise<MetaConfiguration> {
  const runtimeEnv = await readRuntimeEnvironment();
  const pageAccessToken = requiredRuntimeString(
    runtimeEnv.META_PAGE_ACCESS_TOKEN,
  );
  const instagramBusinessAccountId = requiredRuntimeString(
    runtimeEnv.META_IG_BUSINESS_ACCOUNT_ID,
  );
  const rawGraphApiVersion = requiredRuntimeString(
    runtimeEnv.META_GRAPH_API_VERSION,
  );
  const graphApiVersion = rawGraphApiVersion.startsWith("v")
    ? rawGraphApiVersion
    : `v${rawGraphApiVersion}`;

  if (
    !/^\d+$/.test(instagramBusinessAccountId) ||
    !/^v\d+\.\d+$/.test(graphApiVersion)
  ) {
    throw new MetaInstagramConfigurationError();
  }

  return {
    pageAccessToken,
    instagramBusinessAccountId,
    graphApiVersion,
  };
}

function isInstagramPermalink(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      (url.hostname === "instagram.com" ||
        url.hostname.endsWith(".instagram.com"))
    );
  } catch {
    return false;
  }
}

function toPublicPost(
  source: InstagramSource,
  value: unknown,
): PublicInstagramPost | null {
  if (!value || typeof value !== "object") {
    return null;
  }

  const media = value as MetaMedia;
  const caption = typeof media.caption === "string" ? media.caption : null;

  if (
    typeof media.id !== "string" ||
    typeof media.media_type !== "string" ||
    typeof media.permalink !== "string" ||
    typeof media.timestamp !== "string" ||
    !isInstagramPermalink(media.permalink) ||
    Number.isNaN(Date.parse(media.timestamp))
  ) {
    return null;
  }

  return {
    source,
    id: media.id,
    caption,
    media_type: media.media_type,
    permalink: media.permalink,
    timestamp: media.timestamp,
  };
}

function parseBusinessDiscoveryResponse(
  source: InstagramSource,
  payload: unknown,
): InstagramSourcePage {
  if (!payload || typeof payload !== "object") {
    throw new MetaInstagramUpstreamError("invalid_response");
  }

  const media = (payload as MetaBusinessDiscoveryResponse).business_discovery
    ?.media?.data;

  if (!Array.isArray(media)) {
    throw new MetaInstagramUpstreamError("invalid_response");
  }

  const posts = media.flatMap((item) => {
    const post = toPublicPost(source, item);
    return post ? [post] : [];
  });
  const after = (payload as MetaBusinessDiscoveryResponse).business_discovery
    ?.media?.paging?.cursors?.after;
  const paging=(payload as MetaBusinessDiscoveryResponse).business_discovery?.media?.paging;
  if (posts.length!==media.length || media.some(item=>typeof item==="object" && item && "caption" in item && item.caption!=null && typeof item.caption!=="string") ||
      (after!=null && (typeof after!=="string" || !/^[A-Za-z0-9_-]{1,2000}$/.test(after))) ||
      (paging && "next" in paging && paging.next && !after))
    throw new MetaInstagramUpstreamError("invalid_response");
  return { source, posts, nextCursor: typeof after === "string" && after ? after : null };
}

export async function fetchBusinessDiscoverySourcePage(
  source: InstagramSource,
  configuration: MetaConfiguration,
  after?: string | null,
): Promise<InstagramSourcePage> {
  const cursor = after && /^[A-Za-z0-9_-]{1,2000}$/.test(after) ? after : null;
  if (after && !cursor) {
    throw new MetaInstagramUpstreamError("invalid_response");
  }
  const fields =
    `business_discovery.username(${source})` +
    `{media.limit(${POSTS_PER_SOURCE})${cursor ? `.after(${cursor})` : ""}` +
    "{id,caption,media_type,permalink,timestamp}}";
  const url = new URL(
    `/${configuration.graphApiVersion}/${configuration.instagramBusinessAccountId}`,
    GRAPH_API_ORIGIN,
  );
  url.searchParams.set("fields", fields);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      method: "GET",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${configuration.pageAccessToken}`,
      },
      cache: "no-store",
      redirect: "manual",
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new MetaInstagramUpstreamError("request_failed");
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new MetaInstagramUpstreamError("invalid_response");
    }

    return parseBusinessDiscoveryResponse(source, payload);
  } catch (error) {
    if (error instanceof MetaInstagramUpstreamError) {
      throw error;
    }

    if (controller.signal.aborted) {
      throw new MetaInstagramUpstreamError("timeout");
    }

    throw new MetaInstagramUpstreamError("request_failed");
  } finally {
    clearTimeout(timeout);
  }
}

export async function getPublicInstagramPosts(): Promise<
  PublicInstagramPost[]
> {
  const configuration = await readMetaConfiguration();
  const sourceResults = await Promise.allSettled(
    INSTAGRAM_SOURCES.map((source) =>
      fetchBusinessDiscoverySourcePage(source, configuration),
    ),
  );

  const pages = sourceResults.flatMap((result) =>
    result.status === "fulfilled" ? [result.value] : [],
  );
  if (pages.length === 0) throw new MetaInstagramUpstreamError("request_failed");

  return pages
    .flatMap((page) => page.posts)
    .sort((left, right) => right.timestamp.localeCompare(left.timestamp));
}

export async function getInstagramSourcePages(options: {
  maxPages?: number;
  cursors?: Partial<Record<InstagramSource, string | null>>;
  only433?: boolean;
  beforePage: (source: InstagramSource) => Promise<void>;
}): Promise<{ pages: InstagramSourcePage[]; failures: InstagramSource[] }> {
  const configuration = await readMetaConfiguration();
  const maxPages = Math.max(1, Math.min(options.maxPages ?? 3, 5));
  const pages: InstagramSourcePage[] = [];
  const failures: InstagramSource[] = [];
  for (const source of INSTAGRAM_SOURCES) {
    if (options.only433 && source !== "433") continue;
    let cursor = options.cursors?.[source] ?? null;
    const seen = new Set<string>();
    for (let pageNumber = 0; pageNumber < maxPages; pageNumber += 1) {
      // Loss of authority stops the cycle, not just this provider page.
      await options.beforePage(source);
      try {
        const page = await fetchBusinessDiscoverySourcePage(source, configuration, cursor);
        if (cursor) seen.add(cursor);
        if (page.nextCursor && seen.has(page.nextCursor)) throw new MetaInstagramUpstreamError("invalid_response");
        pages.push(page);
        if (!page.nextCursor || page.posts.length === 0) break;
        cursor = page.nextCursor;
      } catch {
        failures.push(source);
        break;
      }
    }
  }
  return { pages, failures };
}
