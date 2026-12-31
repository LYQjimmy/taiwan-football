import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  getPublishedNewsArticle,
  getPublishedNewsArticleWithIntelligence,
} from "../../../lib/news/public.server";
import {
  filterVerifiedPublicSources,
  formatSourceLinkLabel,
  getNewsCategoryLabelZh,
} from "../../../lib/news/intelligence/presentation";
import {
  formatPhotoAttributionZh,
  resolveArticlePhoto,
} from "../../../lib/news/photo-catalog";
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
  const verifiedSources = filterVerifiedPublicSources(article.sources);
  const articlePhoto = resolveArticlePhoto(article);
  const bodyParagraphs =
    article.body_paragraphs && article.body_paragraphs.length > 0
      ? article.body_paragraphs
      : (article.body ?? "")
          .split(/\n+/)
          .map((p) => p.trim())
          .filter(Boolean);
  const hasEntities =
    article.clubs.length > 0 ||
    article.players.length > 0 ||
    article.competitions.length > 0;
  const articleJsonLd = buildNewsArticleJsonLd({
    id: article.id,
    title: article.title,
    summary: article.summary,
    publishedAt: article.published_at,
    updatedAt: article.updated_at,
    sourceNames: verifiedSources.map((s) => s.name),
  });
  return (
    <>
      <JsonLd data={articleJsonLd} />
      <main>
      <SiteNav active="transfer-news" />
      <header className="hero hero--news-detail"><div className="hero__inner">
        <p className="eyebrow">
          {getNewsCategoryLabelZh(article.category)} · {intel.conservativeTierLabelZh}
          {article.stage_label_zh ? ` · ${article.stage_label_zh}` : ""}
        </p>
        <h1>{article.title}</h1><div className="hero__rule"><span /></div>
      </div></header>
      <article className="news-detail">
        <Link className="news-back" href="/transfer-news">← 回到轉會＆重大新聞</Link>
        <section className="news-intel-panel" aria-label="證據與可信度說明">
          <div className="news-intel-panel__head">
            <span className={`credibility-badge credibility-badge--${intel.grade}`}>
              {intel.conservativeTierLabelZh}
            </span>
            {intel.gradeLabelZh !== intel.conservativeTierLabelZh ? (
              <span className="source-count-pill">評級：{intel.gradeLabelZh}</span>
            ) : null}
            <span className="source-count-pill">{intel.sourceCountBadgeZh}</span>
            {article.stage_label_zh ? (
              <span className="source-count-pill">{article.stage_label_zh}</span>
            ) : null}
          </div>
          <p>{intel.explanationZh}</p>
          {intel.cautionZh ? <p className="news-caution" role="note">{intel.cautionZh}</p> : null}
        </section>
        <figure className="news-detail__figure">
          <div className="news-detail__media">
            <img
              src={articlePhoto.path}
              alt={articlePhoto.altZh}
              width={articlePhoto.width}
              height={articlePhoto.height}
            />
          </div>
          <figcaption className="news-detail__caption">
            <span>{formatPhotoAttributionZh(articlePhoto)}</span>
            <a
              href={articlePhoto.commonsUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              檢視原始授權頁 ↗
            </a>
          </figcaption>
        </figure>
        <p className="news-detail__lead">{article.summary}</p>
        {article.bullet_points && article.bullet_points.length > 0 ? (
          <section className="news-bullets" aria-label="重點整理">
            <h2>重點整理</h2>
            <ul>
              {article.bullet_points.map((point, index) => (
                <li key={index}>{point}</li>
              ))}
            </ul>
          </section>
        ) : null}
        {bodyParagraphs.length > 0 ? (
          <section className="news-body" aria-label="事件概述">
            <h2>事件概述</h2>
            {bodyParagraphs.map((paragraph, index) => (
              <p key={index}>{paragraph}</p>
            ))}
          </section>
        ) : null}
        {hasEntities ? (
          <section className="news-entities" aria-label="相關球隊與球員">
            <h2>相關球隊與球員</h2>
            <div className="news-entity-tags">
              {article.clubs.map((club) => (
                <span key={`club-${club}`} className="news-entity-tag news-entity-tag--club">
                  {club}
                </span>
              ))}
              {article.players.map((player) => (
                <span key={`player-${player}`} className="news-entity-tag news-entity-tag--player">
                  {player}
                </span>
              ))}
              {article.competitions.map((comp) => (
                <span key={`comp-${comp}`} className="news-entity-tag news-entity-tag--comp">
                  {comp}
                </span>
              ))}
            </div>
          </section>
        ) : null}
        {article.category === "transfer" && article.transfer ? <dl className="transfer-facts">
          <div><dt>{article.transfer.outcome && article.transfer.outcome !== "pending" ? "曾達進度" : "目前狀態"}</dt><dd>{article.stage_label_zh ?? article.transfer.status ?? "未標示"}</dd></div>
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
        <section className="news-sources" aria-label="原始報導來源列表">
          <h2>原始消息來源</h2>
          <ul className="news-sources-list">
            {verifiedSources.map((source) => (
              <li key={`${source.name}-${source.permalink}`} className="news-sources-item">
                <a
                  href={source.permalink}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="source-attribution-link"
                >
                  {formatSourceLinkLabel(source)}
                </a>
                {source.headline ? (
                  <p className="news-sources-item__headline">{`原文標題：${source.headline}`}</p>
                ) : null}
                <time dateTime={source.published_at}>
                  {`發布時間：${formatTaipeiDateTime(source.published_at)}（台灣時間）`}
                </time>
              </li>
            ))}
          </ul>
        </section>
        <p className="news-disclaimer">本文僅依已驗證且獲授權之原始消息整理繁體中文摘要，可信度由獨立來源與證據規則自動判定，不包含 AI 推測或虛構來源；消息狀態可能隨後續來源更新。</p>
      </article>
    </main>
    </>
  );
}
