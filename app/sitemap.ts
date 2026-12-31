import type { MetadataRoute } from "next";
import {
  isPublicGuidesNavEnabled,
  isPublicNewsSitemapEnabled,
  type DeployedReads,
} from "../db";
import { listPublishedGuidesServer } from "../lib/editorial/guides.server";
import {
  absoluteUrl,
  INDEXABLE_ROUTES,
  isIndexableEnvironment,
} from "../lib/seo";

export const dynamic = "force-dynamic";

export async function buildSitemapEntries(
  readsOverride?: DeployedReads,
  indexable: boolean = isIndexableEnvironment(),
): Promise<MetadataRoute.Sitemap> {
  if (!indexable) {
    return [];
  }

  const fallback: MetadataRoute.Sitemap = [{ url: absoluteUrl("/") }];

  try {
    const [newsEnabled, guidesEnabled] = await Promise.all([
      isPublicNewsSitemapEnabled(readsOverride),
      isPublicGuidesNavEnabled(readsOverride),
    ]);

    const routes: string[] = [];
    for (const route of INDEXABLE_ROUTES) {
      if (route === "/about" && newsEnabled) {
        routes.push("/transfer-news");
      }
      routes.push(route);
    }
    if (guidesEnabled) {
      routes.push("/guides");
      const publishedGuides = await listPublishedGuidesServer({
        readsOverride,
      });
      for (const guide of publishedGuides) {
        routes.push(`/guides/${guide.slug}`);
      }
    }

    const entries = routes.flatMap((route) => {
      try {
        const url = new URL(absoluteUrl(route));

        if (url.protocol !== "https:" || url.search || url.hash) {
          return [];
        }

        return [{ url: url.toString() }];
      } catch {
        return [];
      }
    });

    return entries.length > 0 ? entries : fallback;
  } catch {
    return fallback;
  }
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  return buildSitemapEntries();
}
