import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { deployedReads } from "../../../db";
import {
  EDITORIAL_CATEGORY_LABELS_ZH,
  listPublishedGuides,
  parseMarkdownBlocks,
} from "../../../lib/editorial/guides";
import { getPublishedGuideBySlugServer } from "../../../lib/editorial/guides.server";
import { getCompetitionBySlug } from "../../../lib/matches/catalog";
import { formatTaipeiDateTime } from "../../../lib/matches/normalize";
import {
  absoluteUrl,
  buildGuideArticleJsonLd,
  defaultOgImage,
  getRobotsMetadata,
  SITE_NAME,
} from "../../../lib/seo";
import JsonLd from "../../JsonLd";
import SiteNav from "../../SiteNav";

export const dynamic = "force-dynamic";

type Props = {
  params: Promise<{ slug: string }>;
};

export function generateStaticParams() {
  return listPublishedGuides().map((guide) => ({ slug: guide.slug }));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const reads = await deployedReads();
  if (reads.isFailClosed || !reads.guides) {
    return { title: "頁面不存在", robots: getRobotsMetadata(false) };
  }
  const { slug } = await params;
  const guide = await getPublishedGuideBySlugServer(slug, { readsOverride: reads });
  if (!guide) {
    return { title: "指南不存在", robots: getRobotsMetadata(false) };
  }
  const url = absoluteUrl(`/guides/${guide.slug}`);
  return {
    title: guide.title,
    description: guide.summary,
    alternates: { canonical: url },
    robots: getRobotsMetadata(),
    openGraph: {
      type: "article",
      locale: "zh_TW",
      url,
      siteName: SITE_NAME,
      title: `${guide.title}｜${SITE_NAME}`,
      description: guide.summary,
      publishedTime: guide.publishedAt,
      modifiedTime: guide.updatedAt,
      images: [defaultOgImage(guide.title)],
    },
    twitter: {
      card: "summary_large_image",
      title: `${guide.title}｜${SITE_NAME}`,
      description: guide.summary,
      images: [absoluteUrl("/og.png")],
    },
  };
}

export default async function GuideDetailPage({ params }: Props) {
  const reads = await deployedReads();
  if (reads.isFailClosed || !reads.guides) {
    notFound();
  }
  const { slug } = await params;
  const guide = await getPublishedGuideBySlugServer(slug, { readsOverride: reads });
  if (!guide) {
    notFound();
  }

  const blocks = parseMarkdownBlocks(guide.markdownBody);
  const relatedCompetitions = guide.competitionSlugs
    .map((s) => getCompetitionBySlug(s))
    .filter((c): c is NonNullable<typeof c> => Boolean(c));
  const jsonLd = buildGuideArticleJsonLd({
    slug: guide.slug,
    title: guide.title,
    summary: guide.summary,
    publishedAt: guide.publishedAt,
    updatedAt: guide.updatedAt,
    tags: guide.tags,
  });

  return (
    <>
      <JsonLd data={jsonLd} />
      <main>
        <SiteNav active="guides" />
        <header className="hero hero--news-detail">
          <div className="hero__inner">
            <p className="eyebrow">
              {EDITORIAL_CATEGORY_LABELS_ZH[guide.category]} · 約 {guide.readingMinutes} 分鐘閱讀
            </p>
            <h1>{guide.title}</h1>
            <p className="matches-hero__intro">{guide.subtitle}</p>
            <div className="hero__rule" aria-hidden="true">
              <span />
            </div>
          </div>
        </header>

        <article className="guide-detail">
          <div className="guide-detail__nav">
            <Link className="news-back" href="/guides">
              ← 回到看球指南與專欄
            </Link>
            <time dateTime={guide.updatedAt}>
              更新於 {formatTaipeiDateTime(guide.updatedAt)}（台灣時間）
            </time>
          </div>

          {guide.keyTakeaways.length > 0 ? (
            <section className="guide-takeaways" aria-label="重點摘要">
              <h2>快速重點</h2>
              <ul>
                {guide.keyTakeaways.map((item, idx) => (
                  <li key={idx}>{item}</li>
                ))}
              </ul>
            </section>
          ) : null}

          <div className="guide-body">
            {blocks.map((block, index) => {
              if (block.type === "h2") return <h2 key={index}>{block.text}</h2>;
              if (block.type === "h3") return <h3 key={index}>{block.text}</h3>;
              if (block.type === "quote") {
                return (
                  <blockquote className="guide-callout" key={index}>
                    {block.text}
                  </blockquote>
                );
              }
              if (block.type === "ul") {
                return (
                  <ul key={index}>
                    {block.items.map((item, itemIdx) => (
                      <li key={itemIdx}>{item}</li>
                    ))}
                  </ul>
                );
              }
              return <p key={index}>{block.text}</p>;
            })}
          </div>

          {relatedCompetitions.length > 0 ? (
            <section className="guide-related-links" aria-label="相關賽事賽程">
              <h2>相關聯賽賽程</h2>
              <div className="digest-leagues">
                {relatedCompetitions.map((comp) => (
                  <Link key={comp.id} href={`/matches/${comp.slug}`}>
                    {comp.shortName}賽程 →
                  </Link>
                ))}
              </div>
            </section>
          ) : null}
        </article>
      </main>
    </>
  );
}
