import type { Metadata } from "next";
import Link from "next/link";
import {
  listPublishedNewsWithIntelligence,
  type PublicNewsArticle,
} from "../../lib/news/public.server";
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
  type NewsPhotoEntry,
} from "../../lib/news/photo-catalog";
import { absoluteUrl, getRobotsMetadata, SITE_NAME } from "../../lib/seo";
import SiteNav from "../SiteNav";

export const dynamic = "force-dynamic";

const transferNewsUrl = absoluteUrl("/transfer-news");
const description = "整理轉會動態、傷病與人事及重大足壇新聞，提供台灣繁中摘要與可點擊原始媒體出處。";

export const metadata: Metadata = {
  title: "轉會＆重大新聞",
  description,
  alternates: { canonical: transferNewsUrl },
  robots: getRobotsMetadata(),
  openGraph: {
    type: "website", locale: "zh_TW", url: transferNewsUrl, siteName: SITE_NAME,
    title: `轉會＆重大新聞｜${SITE_NAME}`, description,
  },
  twitter: { card: "summary", title: `轉會＆重大新聞｜${SITE_NAME}`, description },
};

const statusLabels: Record<string, string> = {
  collapsed: "談判破裂", cancelled: "交易取消", staying: "留隊", completed: "轉會完成",
  rumour: "傳聞", interest: "關注", contact: "已接觸", negotiations: "談判中",
  bid: "已報價", agreement: "達成協議", here_we_go: "Here we go", official: "來源稱已官宣",
};

function date(value: string) {
  return new Intl.DateTimeFormat("zh-TW", { year: "numeric", month: "short", day: "numeric", timeZone: "Asia/Taipei" }).format(new Date(value));
}

function NewsCard({
  article,
  intelligence,
  photo,
  featured = false,
}: {
  article: PublicNewsArticle;
  intelligence?: ArticleIntelligenceSummary;
  photo: NewsPhotoEntry;
  featured?: boolean;
}) {
  const outcome = article.transfer?.outcome;
  const status =
    article.category === "transfer"
      ? outcome && outcome !== "pending"
        ? outcome
        : article.transfer?.status
      : null;
  const stageBadge =
    article.stage_label_zh?.trim() ||
    (status ? (statusLabels[status] ?? status) : null);
  const intel = intelligence ?? assessPublishedArticleIntelligence(article);
  const verifiedSources = filterVerifiedPublicSources(article.sources);
  const entityTags = [...article.clubs.slice(0, 3), ...article.players.slice(0, 2)].slice(0, 4);
  return (
    <article className={featured ? "news-card news-hero-card" : "news-card"}>
      <figure className="news-card__figure">
        <Link
          href={`/transfer-news/${article.id}`}
          className="news-card__media"
          aria-label={article.title}
        >
          <img
            src={photo.path}
            alt={photo.altZh}
            width={photo.width}
            height={photo.height}
            loading={featured ? "eager" : "lazy"}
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
          <time dateTime={article.published_at}>{date(article.published_at)}</time>
        </div>
        <h2><Link href={`/transfer-news/${article.id}`}>{article.title}</Link></h2>
        <p className="news-card__summary">{article.summary}</p>
        {entityTags.length > 0 ? (
          <div className="news-card__tags" aria-label="相關球隊與焦點人物">
            {entityTags.map((tag) => (
              <span key={tag} className="news-card__tag">{tag}</span>
            ))}
          </div>
        ) : null}
        <div className="news-card__footer">
          <div className="news-card__sources">
            <span className="news-card__sources-label">原文出處：</span>
            {verifiedSources.length > 0 ? (
              verifiedSources.map((src) => (
                <a
                  key={`${src.name}-${src.permalink}`}
                  href={src.permalink}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="source-attribution-link"
                >
                  {formatCardSourceLabel(src)}
                </a>
              ))
            ) : (
              <span className="source-attribution-fallback">
                {article.source}
              </span>
            )}
            <span className="news-card__source-count">（{intel.sourceCountBadgeZh}）</span>
          </div>
          {stageBadge ? (
            <strong className={`status${status ? ` status--${status}` : ""}`}>
              {stageBadge}
            </strong>
          ) : null}
        </div>
      </div>
    </article>
  );
}

type Filters = Record<string, string | string[] | undefined>;

export default async function TransferNewsPage({ searchParams }: { searchParams: Promise<Filters> }) {
  const params = await searchParams;
  const field = (key: string) => typeof params[key] === "string" ? params[key].trim().slice(0, 80) : "";
  const q = field("q");
  const day = field("day");
  const category = field("category");
  const league = field("league");
  const credibility = field("credibility");
  let articles: PublicNewsArticle[] = [];
  let intelligenceByArticleId: Record<string, ArticleIntelligenceSummary> = {};
  let unavailable = false;
  try {
    const res = await listPublishedNewsWithIntelligence({ limit: 18 });
    articles = res.articles;
    intelligenceByArticleId = res.intelligenceByArticleId;
  } catch {
    unavailable = true;
  }
  const leagues = [...new Set(articles.flatMap(a => a.competitions))].sort();
  const taipei = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Taipei" });
  const normalize = (text: string) => text.normalize("NFKC").toLowerCase();
  const term = normalize(q);
  const matches = articles.filter(a => {
    const intel = intelligenceByArticleId[a.id] ?? assessPublishedArticleIntelligence(a);
    return (
      (!day || taipei.format(new Date(a.published_at)) === day) &&
      (!category || category === a.category) &&
      (!league || a.competitions.includes(league)) &&
      (!credibility || intel.grade === credibility) &&
      (!term || [a.title, a.summary, ...a.clubs, ...a.players, ...a.competitions].some(text => normalize(text).includes(term)))
    );
  });
  const heroArticle = matches[0] ?? null;
  const gridArticles = matches.slice(1);
  return (
    <main>
      <SiteNav active="transfer-news" />
      <header className="hero hero--news">
        <div className="hero__inner">
          <p className="eyebrow">TRANSFER &amp; MAJOR NEWS</p>
          <h1>轉會＆<br />重大新聞</h1>
          <div className="hero__rule"><span /></div>
        </div>
      </header>
      <section className="news-shell" aria-labelledby="latest-news">
        <div className="news-intro">
          <div><p className="eyebrow eyebrow--dark">VERIFIED SOURCE MATERIAL</p><h2 id="latest-news">最新消息</h2></div>
        </div>
        {!unavailable && articles.length > 0 && <>
          <form className="news-search" role="search" action="/transfer-news#latest-news" method="get">
            <label>關鍵字<input type="search" name="q" maxLength={80} defaultValue={q} placeholder="標題、摘要、球隊或球員" /></label>
            <label>分類<select name="category" defaultValue={category}>
              <option value="">全部分類</option>
              <option value="transfer">轉會動態</option>
              <option value="personnel">傷病與人事</option>
              <option value="major_news">足壇焦點</option>
            </select></label>
            <label>發布日（台灣時間）<input name="day" type="date" defaultValue={day} /></label>
            <label>聯賽／賽事<select name="league" defaultValue={league}>
              <option value="">全部賽事</option>
              {leagues.map(name => <option key={name} value={name}>{name}</option>)}
              {league && !leagues.includes(league) && <option value={league}>已不在清單的賽事</option>}
            </select></label>
            <label>可信度分級<select name="credibility" defaultValue={credibility}>
              <option value="">全部等級</option>
              <option value="official_confirmed">官方確認</option>
              <option value="high_credibility">高可信度</option>
              <option value="credible">具可信度</option>
              <option value="unverified">尚待證實</option>
              <option value="disputed">存疑</option>
            </select></label>
            <button type="submit">搜尋</button>
            <a href="/transfer-news#latest-news">清除篩選</a>
          </form>
          <p className="news-count" role="status">僅搜尋最新 {articles.length} 則已發布新聞，符合 {matches.length} 則。賽事選項依新聞標註顯示。</p>
        </>}
        {unavailable ? (
          <div className="news-state"><strong>新聞資料暫時無法載入</strong><p>既有網站其他功能不受影響，請稍後再試。</p></div>
        ) : articles.length === 0 ? (
          <div className="news-state"><strong>新聞正在整理中</strong><p>目前尚無已發布內容</p></div>
        ) : matches.length === 0 ? (
          <div className="news-state"><strong>沒有符合條件的新聞</strong><p>請改用其他關鍵字，或清除篩選。</p></div>
        ) : (
          <div className="news-editorial-layout">
            {heroArticle ? (
              <NewsCard
                key={heroArticle.id}
                article={heroArticle}
                intelligence={intelligenceByArticleId[heroArticle.id]}
                photo={resolveArticlePhoto(heroArticle)}
                featured
              />
            ) : null}
            {gridArticles.length > 0 ? (
              <div className="news-grid">
                {gridArticles.map((article) => (
                  <NewsCard
                    key={article.id}
                    article={article}
                    intelligence={intelligenceByArticleId[article.id]}
                    photo={resolveArticlePhoto(article)}
                  />
                ))}
              </div>
            ) : null}
          </div>
        )}
      </section>
    </main>
  );
}
