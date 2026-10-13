import "server-only";

import { getD1 } from "../../db";
import { getInstagramSourcePages, INSTAGRAM_SOURCES, type InstagramSource } from "../meta-instagram.server";
import { upsertRawPosts } from "../raw-posts.server";
import { processPendingNews } from "./pipeline.server";
import { updateSourceHealth } from "./source-health.server";

export async function runNewsSync(options: { maxPages?: number; processLimit?: number } = {}) {
  const database = await getD1();
  const existing = await database.prepare(`SELECT source, next_cursor FROM source_health
    WHERE source IN ('fabriziorom','433')`).all<{ source: InstagramSource; next_cursor: string | null }>();
  const cursors: Partial<Record<InstagramSource, string | null>> = {};
  for (const row of existing.results ?? []) cursors[row.source] = row.next_cursor;
  const attemptedAt = new Date().toISOString();
  const result = await getInstagramSourcePages({ maxPages: options.maxPages, cursors });
  const totals: Record<InstagramSource, number> = { fabriziorom: 0, "433": 0 };
  for (const source of INSTAGRAM_SOURCES) {
    const pages = result.pages.filter((page) => page.source === source);
    const posts = pages.flatMap((page) => page.posts);
    totals[source] = posts.length;
    if (posts.length) await upsertRawPosts(posts);
    const failed = result.failures.includes(source);
    const newest = [...posts].sort((left, right) => right.timestamp.localeCompare(left.timestamp))[0];
    const cursor = pages.at(-1)?.nextCursor ?? null;
    await updateSourceHealth(database, {
      source, attemptedAt, success: !failed, errorClass: failed ? "meta_upstream" : null,
      newestPostId: newest?.id ?? null, newestPublishedAt: newest?.timestamp ?? null,
      nextCursor: cursor, possibleGap: failed || Boolean(cursor),
    });
  }
  const processing = await processPendingNews({ limit: options.processLimit ?? 8, database });
  return { sourceCounts: totals, failures: result.failures, processing };
}
