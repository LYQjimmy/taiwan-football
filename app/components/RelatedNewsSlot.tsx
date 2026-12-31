import Link from "next/link";
import { formatTaipeiDateTime } from "../../lib/matches/normalize";
import type { PublicNewsArticle } from "../../lib/news/public.server";
import {
  assessPublishedArticleIntelligence,
  filterVerifiedPublicSources,
  formatCardSourceLabel,
  getNewsCategoryLabelZh,
  type ArticleIntelligenceSummary,
} from "../../lib/news/intelligence/presentation";
import {
  formatShortPhotoCreditZh,
  resolveArticlePhoto,
} from "../../lib/news/photo-catalog";

type RelatedNewsSlotProps = {
  heading: string;
  eyebrow?: string;
  articles: readonly PublicNewsArticle[];
  intelligenceByArticleId?: Record<string, ArticleIntelligenceSummary>;
  newsEnabled: boolean;
  maxItems?: number;
};

/**
 * Modular slot displaying related transfer & major news on competition or team
 * match views. Fails closed to `null` whenever the news feature flag is off so
 * zero 404 `/transfer-news` links are ever emitted in P0 or v1.1-matches mode.
 */
export function RelatedNewsSlot({
  heading,
  eyebrow = "RELATED TRANSFERS & NEWS",
  articles,
  intelligenceByArticleId,
  newsEnabled,
  maxItems = 3,
}: RelatedNewsSlotProps) {
  if (!newsEnabled || articles.length === 0) {
    return null;
  }

  const visible = articles.slice(0, maxItems);

  return (
    <section className="related-news-slot" aria-label={heading}>
      <div className="match-list-heading">
        <div>
          <p className="eyebrow eyebrow--dark">{eyebrow}</p>
          <h2>{heading}</h2>
        </div>
        <Link className="digest-link" href="/transfer-news#latest-news">
          瀏覽全部轉會＆重大新聞 →
        </Link>
      </div>
      <div className="related-news-grid">
        {visible.map((article) => {
          const intel =
            intelligenceByArticleId?.[article.id] ??
            assessPublishedArticleIntelligence(article);
          const verifiedSources = filterVerifiedPublicSources(article.sources);
          const photo = resolveArticlePhoto(article);
          return (
            <article className="news-card related-news-card" key={article.id}>
              <figure className="news-card__figure">
                <Link
                  href={`/transfer-news/${article.id}`}
                  className="news-card__media related-news-card__media"
                  aria-label={article.title}
                >
                  <img
                    src={photo.path}
                    alt={photo.altZh}
                    width={photo.width}
                    height={photo.height}
                    loading="lazy"
                  />
                </Link>
                <figcaption className="news-card__credit">
                  {formatShortPhotoCreditZh(photo)}
                </figcaption>
              </figure>
              <div className="news-card__body">
                <div className="news-card__meta">
                  <span>{getNewsCategoryLabelZh(article.category)}</span>
                  <span
                    className={`credibility-badge credibility-badge--${intel.grade}`}
                    title={`詳細評級：${intel.gradeLabelZh}（${intel.sourceCountBadgeZh}）`}
                  >
                    {intel.conservativeTierLabelZh}
                  </span>
                  <time dateTime={article.published_at}>
                    {formatTaipeiDateTime(article.published_at)}
                  </time>
                </div>
                <h3>
                  <Link href={`/transfer-news/${article.id}`}>
                    {article.title}
                  </Link>
                </h3>
                <p>{article.summary}</p>
                <div className="related-news-card__sources">
                  {verifiedSources.length > 0 ? (
                    <>
                      <span className="news-card__sources-label">原文出處：</span>
                      {verifiedSources.slice(0, 3).map((src) => (
                        <a
                          key={`${src.name}-${src.permalink}`}
                          href={src.permalink}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="source-attribution-link"
                        >
                          {formatCardSourceLabel(src)}
                        </a>
                      ))}
                    </>
                  ) : (
                    <span className="source-attribution-fallback">
                      來源：{article.source}（{intel.sourceCountBadgeZh}）
                    </span>
                  )}
                </div>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
