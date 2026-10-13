import type { MetadataRoute } from "next";
import {
  absoluteUrl,
  INDEXABLE_ROUTES,
  isIndexableEnvironment,
} from "../lib/seo";

export default function sitemap(): MetadataRoute.Sitemap {
  if (!isIndexableEnvironment()) {
    return [];
  }

  const fallback: MetadataRoute.Sitemap = [{ url: absoluteUrl("/") }];

  try {
    const entries = INDEXABLE_ROUTES.flatMap((route) => {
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
