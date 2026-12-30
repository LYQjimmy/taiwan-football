import type { MetadataRoute } from "next";
import { isPublicGuidesNavEnabled } from "../db";
import { listPublishedGuides } from "../lib/editorial/guides";
import {
  absoluteUrl,
  INDEXABLE_ROUTES,
  isIndexableEnvironment,
} from "../lib/seo";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  if (!isIndexableEnvironment()) {
    return [];
  }

  const fallback: MetadataRoute.Sitemap = [{ url: absoluteUrl("/") }];

  try {
    const guidesEnabled = await isPublicGuidesNavEnabled();
    const routes: string[] = [...INDEXABLE_ROUTES];
    if (guidesEnabled) {
      routes.push("/guides");
      for (const guide of listPublishedGuides()) {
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
