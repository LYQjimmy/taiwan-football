import type { Metadata } from "next";
import Link from "next/link";
import { isPublicNewsNavEnabled } from "../../db";
import { EDITORIAL_CATEGORY_LABELS_ZH } from "../../lib/editorial/guides";
import { getCompetitionBySlug } from "../../lib/matches/catalog";
import { formatTaipeiDateTime } from "../../lib/matches/normalize";
import { displayTeamName } from "../../lib/matches/team-names";
import { assessPublishedArticleIntelligence } from "../../lib/news/intelligence/presentation";
import {
  runSiteSearch,
  sanitizeSearchQuery,
  sanitizeSearchType,
} from "../../lib/search.server";
import {
  BROADCAST_FILTER_OPTIONS,
  sanitizeBroadcastFilter,
  type SearchResultType,
} from "../../lib/search-utils";
import { absoluteUrl, SITE_NAME } from "../../lib/seo";
import { CompetitionBadge } from "../components/CompetitionBadge";
import {
  FavoriteCompetitionButton,
  FavoriteTeamButton,
} from "../components/FavoriteButtons";
import { OverviewMatchCard } from "../components/OverviewMatchCard";
import { TeamBadge } from "../components/TeamBadge";
import SiteNav from "../SiteNav";

export const dynamic = "force-dynamic";

const searchUrl = absoluteUrl("/search");

export const metadata: Metadata = {
  title: "全站搜尋",
  description: "以繁體中文或英文搜尋台灣足球人站內的聯賽、球隊、近期賽事與已發布新聞。",
  alternates: { canonical: searchUrl },
  robots: {
    index: false,
    follow: true,
    nocache: true,
  },
  openGraph: {
    type: "website",
    locale: "zh_TW",
    url: searchUrl,
    siteName: SITE_NAME,
    title: `全站搜尋｜${SITE_NAME}`,
  },
};

const QUICK_SUGGESTIONS = [
  "巴塞隆納",
  "Real Madrid",
  "英超",
  "Arsenal",
  "歐冠",
  "拜仁慕尼黑",
  "Manchester City",
  "世界盃資格賽",
] as const;

const BASE_TYPE_TABS: ReadonlyArray<{ id: SearchResultType; label: string }> = [
  { id: "all", label: "全部" },
  { id: "competitions", label: "聯賽" },
  { id: "teams", label: "球隊" },
  { id: "fixtures", label: "賽事" },
  { id: "news", label: "新聞" },
];

type SearchParams = Record<string, string | string[] | undefined>;

function readParam(params: SearchParams, key: string): string {
  const value = params[key];
  return typeof value === "string" ? value : "";
}

function buildSearchHref(options: {
  q?: string;
  type?: SearchResultType;
  broadcast?: string;
}): string {
  const sp = new URLSearchParams();
  if (options.q) sp.set("q", options.q);
  if (options.type && options.type !== "all") sp.set("type", options.type);
  if (options.broadcast && options.broadcast !== "all") {
    sp.set("broadcast", options.broadcast);
  }
  const qs = sp.toString();
  return qs ? `/search?${qs}` : "/search";
}

export default async function SearchPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const params = await searchParams;
  const q = sanitizeSearchQuery(readParam(params, "q"));
  const type = sanitizeSearchType(readParam(params, "type"));
  const broadcast = sanitizeBroadcastFilter(readParam(params, "broadcast"));
  const [result, newsNavEnabled] = await Promise.all([
    runSiteSearch(q, type, broadcast),
    isPublicNewsNavEnabled(),
  ]);

  const typeTabs: ReadonlyArray<{ id: SearchResultType; label: string }> =
    result.scope.guidesEnabled
      ? [...BASE_TYPE_TABS, { id: "guides", label: "看球指南" }]
      : BASE_TYPE_TABS;

  const scopeNotes: string[] = [
    `內建 ${result.scope.competitionsTotal} 項聯賽與賽事目錄`,
    result.scope.matchesReadState === "disabled"
      ? "動態賽程功能尚未啟用（僅提供內建聯賽與球隊對照）"
      : result.scope.matchesUnavailable || result.scope.matchesReadState === "error"
        ? "賽程與已同步球隊資料暫時無法連線（僅提供內建對照）"
        : `現有已同步未來賽事 ${result.scope.fixturesScanned} 場與球隊 ${result.scope.teamsScanned} 支`,
    result.scope.newsUnavailable
      ? "已發布新聞資料暫時無法連線"
      : `最新 ${result.scope.newsScanned} 則已發布新聞`,
    ...(result.scope.guidesEnabled
      ? [`${result.scope.guidesScanned} 篇已發布看球指南`]
      : []),
  ];

  const hasActiveSearch = Boolean(q) || broadcast !== "all";
  const hasVisibleResults = result.visibleCount > 0;
  const activeTabLabel =
    typeTabs.find((tab) => tab.id === type)?.label ?? "全部";
  const activeBroadcastLabel =
    BROADCAST_FILTER_OPTIONS.find((opt) => opt.id === broadcast)?.label ?? "全部平台";

  return (
    <main>
      <SiteNav active="search" />
      <header className="hero hero--search">
        <div className="hero__inner">
          <p className="eyebrow">SITE SEARCH · 中英文雙語查詢</p>
          <h1>全站搜尋</h1>
          <p className="matches-hero__intro">
            支援繁體中文、常用簡稱與英文查詢聯賽、球隊、近期賽事與轉會新聞。
          </p>
          <div className="hero__rule" aria-hidden="true">
            <span />
          </div>
        </div>
      </header>

      <section className="search-shell" aria-label="全站搜尋表單與結果">
        <form className="site-search-form" role="search" action="/search" method="get">
          <label className="site-search-form__field">
            <span>輸入關鍵字（中文或英文）</span>
            <input
              type="search"
              name="q"
              maxLength={80}
              defaultValue={q}
              placeholder="例如：巴薩、Arsenal、英超、Champions League、歐冠"
              autoComplete="off"
            />
          </label>
          {type !== "all" ? <input type="hidden" name="type" value={type} /> : null}
          {broadcast !== "all" ? (
            <input type="hidden" name="broadcast" value={broadcast} />
          ) : null}
          <button type="submit" className="btn-primary">
            搜尋
          </button>
          {hasActiveSearch ? (
            <Link className="btn-secondary" href="/search">
              清除
            </Link>
          ) : null}
        </form>

        <nav className="search-broadcast-bar" aria-label="依台灣合法轉播平台篩選賽程">
          <span className="search-broadcast-bar__label">台灣轉播篩選：</span>
          {BROADCAST_FILTER_OPTIONS.map((opt) => (
            <Link
              key={opt.id}
              href={buildSearchHref({ q, type, broadcast: opt.id })}
              className={`broadcast-filter-chip${broadcast === opt.id ? " is-active" : ""}`}
              aria-current={broadcast === opt.id ? "page" : undefined}
            >
              {opt.label}
            </Link>
          ))}
        </nav>

        <div className="search-scope-box" role="note" aria-label="實際搜尋範圍說明">
          <strong>實際搜尋範圍</strong>
          <p>
            本次搜尋涵蓋：{scopeNotes.join("；")}。不含歷史完賽比分、即時賽況或站外未同步資料。
          </p>
        </div>

        {!hasActiveSearch ? (
          <div className="search-empty-guide">
            <h2>試試看熱門關鍵字</h2>
            <p>支援中文全名、常見暱稱（如巴薩、皇馬、槍手、紅魔）與英文名稱查詢。</p>
            <div className="search-suggestions">
              {QUICK_SUGGESTIONS.map((term) => (
                <Link
                  key={term}
                  className="suggestion-chip"
                  href={`/search?q=${encodeURIComponent(term)}`}
                >
                  {term}
                </Link>
              ))}
            </div>
          </div>
        ) : (
          <>
            <div className="search-summary-bar">
              <p role="status">
                {q ? (
                  <>
                    關鍵字「<strong>{q}</strong>」
                  </>
                ) : null}
                {broadcast !== "all" ? (
                  <>
                    {q ? " · " : null}轉播平台「<strong>{activeBroadcastLabel}</strong>」
                  </>
                ) : null}
                {type === "all" ? (
                  <>
                    共找到 <strong>{result.counts.total}</strong> 筆結果（聯賽{" "}
                    {result.counts.competitions}、球隊 {result.counts.teams}
                    、賽事 {result.counts.fixtures}、新聞 {result.counts.news}
                    {result.scope.guidesEnabled
                      ? `、看球指南 ${result.counts.guides}`
                      : ""}
                    ）
                  </>
                ) : (
                  <>
                    在「{activeTabLabel}」分類顯示{" "}
                    <strong>{result.visibleCount}</strong> 筆結果（全部分類共{" "}
                    {result.counts.total} 筆）
                  </>
                )}
              </p>
              <nav className="search-type-tabs" aria-label="依結果類型篩選">
                {typeTabs.map((tab) => {
                  const count =
                    tab.id === "all"
                      ? result.counts.total
                      : result.counts[tab.id];
                  const href = buildSearchHref({
                    q,
                    type: tab.id,
                    broadcast,
                  });
                  return (
                    <Link
                      key={tab.id}
                      href={href}
                      className={type === tab.id ? "is-active" : undefined}
                      aria-current={type === tab.id ? "page" : undefined}
                    >
                      {tab.label} ({count})
                    </Link>
                  );
                })}
              </nav>
            </div>

            {!hasVisibleResults ? (
              <div className="match-empty">
                <strong>
                  {type !== "all" && result.counts.total > 0
                    ? `在「${activeTabLabel}」分類找不到符合「${q}」的結果`
                    : `找不到符合「${q}」的結果`}
                </strong>
                <p>
                  {type !== "all" && result.counts.total > 0
                    ? `其他分類仍有 ${result.counts.total} 筆相關結果，可切換至「全部」或上方有結果的分類頁籤查看。`
                    : "請嘗試改用英文隊名、中文全名或縮寫（例如 巴塞隆納 / Barcelona、英超 / Premier League），或切換至「全部」分類。"}
                </p>
                <div className="empty-actions">
                  {type !== "all" ? (
                    <Link
                      className="btn-primary"
                      href={`/search?q=${encodeURIComponent(q)}`}
                    >
                      查看全部分類結果
                    </Link>
                  ) : null}
                  <Link className="btn-secondary" href="/matches">
                    前往比賽中心
                  </Link>
                  {newsNavEnabled ? (
                    <Link className="btn-secondary" href="/transfer-news">
                      前往轉會＆重大新聞
                    </Link>
                  ) : null}
                </div>
              </div>
            ) : (
              <div className="search-results-stack">
                {result.competitions.length > 0 ? (
                  <section className="search-group" aria-labelledby="search-competitions">
                    <div className="search-group__head">
                      <h2 id="search-competitions">
                        聯賽與賽事（{result.competitions.length}）
                      </h2>
                    </div>
                    <div className="competition-grid">
                      {result.competitions.map((competition) => (
                        <div className="competition-card-wrap" key={competition.id}>
                          <Link
                            className="competition-card"
                            href={`/matches/${competition.slug}`}
                          >
                            <span className="competition-card__logo competition-card__logo--badge">
                              <CompetitionBadge
                                slug={competition.slug}
                                fallbackCode={competition.footballDataCode}
                                size={72}
                              />
                            </span>
                            <span className="competition-card__copy">
                              <strong>{competition.shortName}</strong>
                              <small>
                                {competition.nameZh} · {competition.name}
                              </small>
                            </span>
                            <span className="competition-card__arrow" aria-hidden="true">
                              ↗
                            </span>
                          </Link>
                          <div className="competition-card__fav">
                            <FavoriteCompetitionButton
                              slug={competition.slug}
                              label={competition.shortName}
                              compact
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  </section>
                ) : null}

                {result.teams.length > 0 ? (
                  <section className="search-group" aria-labelledby="search-teams">
                    <div className="search-group__head">
                      <h2 id="search-teams">球隊（{result.teams.length}）</h2>
                    </div>
                    <div className="team-search-grid">
                      {result.teams.map((team) => {
                        const displayName = displayTeamName(team);
                        const primarySlug = team.competitionSlugs[0];
                        const primaryComp = primarySlug
                          ? getCompetitionBySlug(primarySlug)
                          : null;
                        return (
                          <article className="team-search-card" key={team.canonicalKey}>
                            <div className="team-search-card__main">
                              <TeamBadge
                                name={team.name}
                                nameZh={team.nameZh}
                                canonicalKey={team.canonicalKey}
                                size={38}
                              />
                              <div className="team-search-card__copy">
                                <strong>{displayName}</strong>
                                <small>{team.name}</small>
                                <span className="team-search-card__meta">
                                  {team.upcomingCount > 0
                                    ? `即將進行 ${team.upcomingCount} 場賽事`
                                    : team.source === "database"
                                      ? "已同步球隊（目前無未來賽事）"
                                      : "內建常用球隊對照"}
                                </span>
                              </div>
                              <FavoriteTeamButton
                                teamKey={team.canonicalKey}
                                name={team.name}
                                nameZh={displayName !== team.name ? displayName : team.nameZh}
                                compact
                              />
                            </div>
                            <div className="team-search-card__links">
                              <Link
                                href={`/matches?view=upcoming&team=${encodeURIComponent(team.canonicalKey)}`}
                              >
                                查看此隊賽程 →
                              </Link>
                              {primaryComp ? (
                                <Link href={`/matches/${primaryComp.slug}`}>
                                  前往{primaryComp.shortName}
                                </Link>
                              ) : null}
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  </section>
                ) : null}

                {result.fixtures.length > 0 ? (
                  <section className="search-group" aria-labelledby="search-fixtures">
                    <div className="search-group__head">
                      <h2 id="search-fixtures">
                        即將進行賽事（{result.fixtures.length}）
                      </h2>
                      <Link className="digest-link" href="/matches">
                        前往完整比賽中心 →
                      </Link>
                    </div>
                    {result.scope.matchesLastUpdatedAt ||
                    result.scope.matchesAttribution ? (
                      <p className="match-attribution">
                        {result.scope.matchesLastUpdatedAt
                          ? `最後更新：${formatTaipeiDateTime(result.scope.matchesLastUpdatedAt)}（台灣時間）`
                          : null}
                        {result.scope.matchesLastUpdatedAt &&
                        result.scope.matchesAttribution
                          ? " · "
                          : null}
                        {result.scope.matchesAttribution}
                      </p>
                    ) : null}
                    <div className="match-grid">
                      {result.fixtures.map((fixture) => (
                        <OverviewMatchCard
                          key={fixture.id}
                          fixture={fixture}
                          broadcastOverrides={result.broadcastOverrides}
                        />
                      ))}
                    </div>
                  </section>
                ) : null}

                {result.news.length > 0 ? (
                  <section className="search-group" aria-labelledby="search-news">
                    <div className="search-group__head">
                      <h2 id="search-news">
                        轉會＆重大新聞（{result.news.length}）
                      </h2>
                      {newsNavEnabled ? (
                        <Link
                          className="digest-link"
                          href={`/transfer-news?q=${encodeURIComponent(q)}#latest-news`}
                        >
                          在新聞頁進階篩選 →
                        </Link>
                      ) : null}
                    </div>
                    <div className="news-grid">
                      {result.news.map((article) => {
                        const intel =
                          result.newsIntelligence[article.id] ??
                          assessPublishedArticleIntelligence(article);
                        return (
                          <article className="news-card" key={article.id}>
                            <div className="news-card__meta">
                              <span>
                                {article.category === "transfer"
                                  ? "轉會"
                                  : article.category === "personnel"
                                    ? "人事"
                                    : "重大新聞"}
                              </span>
                              <span
                                className={`credibility-badge credibility-badge--${intel.grade}`}
                              >
                                {intel.gradeLabelZh}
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
                            <div className="news-card__footer">
                              <span>
                                來源：
                                {article.sources.map((s) => s.name).join("、") ||
                                  article.source}
                                （{intel.sourceCountBadgeZh}）
                              </span>
                              <Link href={`/transfer-news/${article.id}`}>
                                閱讀詳情 →
                              </Link>
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  </section>
                ) : null}

                {result.scope.guidesEnabled && result.guides.length > 0 ? (
                  <section className="search-group" aria-labelledby="search-guides">
                    <div className="search-group__head">
                      <h2 id="search-guides">
                        看球指南與專欄（{result.guides.length}）
                      </h2>
                      <Link className="digest-link" href="/guides">
                        瀏覽全部看球指南 →
                      </Link>
                    </div>
                    <div className="guides-grid">
                      {result.guides.map((guide) => (
                        <article className="guide-card" key={guide.slug}>
                          <div className="guide-card__meta">
                            <span className="guide-category-pill">
                              {EDITORIAL_CATEGORY_LABELS_ZH[guide.category]}
                            </span>
                            <small>約 {guide.readingMinutes} 分鐘閱讀</small>
                          </div>
                          <h3>
                            <Link href={`/guides/${guide.slug}`}>
                              {guide.title}
                            </Link>
                          </h3>
                          <p>{guide.summary}</p>
                          <Link
                            className="digest-link"
                            href={`/guides/${guide.slug}`}
                          >
                            閱讀全文 →
                          </Link>
                        </article>
                      ))}
                    </div>
                  </section>
                ) : null}
              </div>
            )}
          </>
        )}
      </section>
    </main>
  );
}
