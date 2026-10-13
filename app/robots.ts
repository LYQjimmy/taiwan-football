import type { MetadataRoute } from "next";
import {
  CRAWLER_BLOCKED_PATHS,
  isIndexableEnvironment,
  SITE_URL,
} from "../lib/seo";

export default function robots(): MetadataRoute.Robots {
  const rules: MetadataRoute.Robots["rules"] = isIndexableEnvironment()
    ? {
        userAgent: "*",
        allow: "/",
        disallow: [...CRAWLER_BLOCKED_PATHS],
      }
    : {
        userAgent: "*",
        disallow: "/",
      };

  return {
    rules,
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
