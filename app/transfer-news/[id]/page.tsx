import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  getPublishedNewsArticle,
  getPublishedNewsArticleWithIntelligence,
} from "../../../lib/news/public.server";
import { formatSourceLinkLabel } from "../../../lib/news/intelligence/presentation";
import { formatTaipeiDateTime } from "../../../lib/matches/normalize";
import {
  absoluteUrl,
  buildNewsArticleJsonLd,
  defaultOgImage,
  getRobotsMetadata,
  SITE_NAME,
} from "../../../lib/seo";
import JsonLd from "../../JsonLd";
import SiteNav from "../../SiteNav";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  const article = await getPublishedNewsArticle(id).catch(() => null);
  if (!article) return { title: "新聞不存在", robots: getRobotsMetadata(false) };
  const url = absoluteUrl(`/transfer-news/${article.id}`);
  return {
    title: article.title,
    description: article.summary,
    alternates: { canonical: url },
    robots: getRobotsMetadata(),
    openGraph: {
      type: "article",
      locale: "zh_TW",
      url,
      siteName: SITE_NAME,
      title: article.title,
      description: article.summary,
      publishedTime: article.published_at,
      modifiedTime: article.updated_at,
      images: [defaultOgImage(article.title)],
    },
    twitter: {
      card: "summary_large_image",
      title: article.title,
      description: article.summary,
      images: [absoluteUrl("/og.png")],
    },
  };
}

export default async function NewsDetailPage({ params }: Props) {
  const { id } = await params;
  const loaded = await getPublishedNewsArticleWithIntelligence(id).catch(() => null);
  if (!loaded) notFound();
  const { article, intelligence: intel } = loaded;
  const articleJsonLd = buildNewsArticleJsonLd({
    id: article.id,
    title: article.title,
    summary: article.summary,
    publishedAt: article.published_at,
    updatedAt: article.updated_at,
    sourceNames: article.sources.map((s) => s.name),
  });
  return (
    <>
      <JsonLd data={articleJsonLd} />
      <main>
      <SiteNav active="transfer-news" />
      <header className="hero hero--news-detail"><div className="hero__inner">
        <p className="eyebrow">{article.category === "transfer" ? "TRANSFER" : "MAJOR NEWS"} · {intel.gradeLabelZh}</p>
        <h1>{article.title}</h1><div className="hero__rule"><span /></div>
      </div></header>
      <article className="news-detail">
        <Link className="news-back" href="/transfer-news">← 回到轉會＆重大新聞</Link>
        <section className="news-intel-panel" aria-label="證據與可信度說明">
          <div className="news-intel-panel__head">
            <span className={`credibility-badge credibility-badge--${intel.grade}`}>{intel.gradeLabelZh}</span>
            <span className="source-count-pill">{intel.sourceCountBadgeZh}</span>
          </div>
          <p>{intel.explanationZh}</p>
          {intel.cautionZh ? <p className="news-caution" role="note">{intel.cautionZh}</p> : null}
        </section>
        <p className="news-detail__lead">{article.summary}</p>
        {article.transfer ? <dl className="transfer-facts">
          <div><dt>{article.transfer.outcome && article.transfer.outcome !== "pending" ? "曾達進度" : "目前狀態"}</dt><dd>{article.transfer.status ?? "未標示"}</dd></div>
          <div><dt>原球隊</dt><dd>{article.transfer.from_club ?? "來源未提及"}</dd></div>
          <div><dt>目標球隊</dt><dd>{article.transfer.to_club ?? "來源未提及"}</dd></div>
          <div><dt>結果</dt><dd>{article.transfer.outcome ?? "進行中"}</dd></div>
        </dl> : null}
        {intel.timeline.length > 0 ? (
          <section className="news-timeline" aria-label="事件發展時間軸">
            <h2>事件發展時間軸（台灣時間）</h2>
            <ol>
              {intel.timeline.map((step, index) => (
                <li key={`${step.sourceName}-${step.at}-${index}`}>
                  <time dateTime={step.at}>{formatTaipeiDateTime(step.at)}</time>
                  <strong>{step.labelZh}</strong>
                  <span>來源：{step.sourceName}</span>
                </li>
              ))}
            </ol>
          </section>
        ) : null}
        <section className="news-sources"><h2>原始消息來源</h2>
          {article.sources.map((source) => (
            <a key={`${source.name}-${source.permalink}`} href={source.permalink} target="_blank" rel="noopener noreferrer">
              {formatSourceLinkLabel(source)}
            </a>
          ))}
        </section>
        <p className="news-disclaimer">本文僅依已驗證且獲授權之原始消息整理繁體中文摘要，可信度由獨立來源與證據規則自動判定，不包含 AI 推測或虛構來源；消息狀態可能隨後續來源更新。</p>
      </article>
    </main>
    </>
  );
}
