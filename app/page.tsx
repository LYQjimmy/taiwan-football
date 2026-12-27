import type { Metadata } from "next";
import Link from "next/link";
import {
  absoluteUrl,
  getRobotsMetadata,
  HOME_DESCRIPTION,
  SITE_NAME,
} from "../lib/seo";
import { isPublicNewsNavEnabled } from "../db";
import { listPublishedNewsWithIntelligence } from "../lib/news/public.server";
import { assessPublishedArticleIntelligence } from "../lib/news/intelligence/presentation";
import { COMPETITIONS } from "../lib/matches/catalog";
import {
  formatTaipeiDateHeading,
  formatTaipeiDateTime,
  taipeiDateKey,
} from "../lib/matches/normalize";
import { evaluateMatchFreshness } from "../lib/matches/freshness";
import { listAllUpcomingFixtures } from "../lib/matches/public.server";
import { FavoriteCompetitionButton } from "./components/FavoriteButtons";
import { MyFootballShortcutCard } from "./components/MyFootballShortcutCard";
import { OverviewMatchCard } from "./components/OverviewMatchCard";
import JsonLd from "./JsonLd";
import SiteNav from "./SiteNav";

const homeUrl = absoluteUrl("/");
const organizationId = `${homeUrl}#organization`;
const websiteId = `${homeUrl}#website`;

export const metadata: Metadata = {
  // All homepage links are absolute. Preserve the root slash and title
  // when Vinext applies same-segment metadata rules.
  metadataBase: null,
  title: { absolute: `職業足球賽制介紹｜${SITE_NAME}` },
  description: HOME_DESCRIPTION,
  alternates: { canonical: homeUrl },
  robots: getRobotsMetadata(),
  openGraph: {
    type: "website",
    locale: "zh_TW",
    url: homeUrl,
    siteName: SITE_NAME,
    title: `職業足球賽制介紹｜${SITE_NAME}`,
    description: HOME_DESCRIPTION,
    images: [
      {
        url: absoluteUrl("/og.png"),
        width: 1733,
        height: 910,
        alt: "職業足球賽制介紹",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: `職業足球賽制介紹｜${SITE_NAME}`,
    description: HOME_DESCRIPTION,
    images: [absoluteUrl("/og.png")],
  },
};

const homeStructuredData = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "Organization",
      "@id": organizationId,
      name: SITE_NAME,
      url: homeUrl,
      description: HOME_DESCRIPTION,
    },
    {
      "@type": "WebSite",
      "@id": websiteId,
      url: homeUrl,
      name: SITE_NAME,
      description: HOME_DESCRIPTION,
      inLanguage: "zh-TW",
      publisher: { "@id": organizationId },
    },
  ],
};

const leagues = [
  ["英格蘭", "英超"],
  ["西班牙", "西甲"],
  ["德國", "德甲"],
  ["義大利", "義甲"],
  ["法國", "法甲"],
];

const championsLeagueClubs = [
  ["英超", "兵工廠、曼城、曼聯、阿斯頓維拉、利物浦"],
  ["西甲", "巴塞隆納、皇家馬德里、馬德里競技等球隊"],
  ["德甲", "拜仁慕尼黑、多特蒙德最具代表性"],
  ["法甲", "巴黎聖日耳曼領軍"],
  ["義甲", "國際米蘭、拿坡里等球隊"],
];

const HOT_COMPETITION_SLUGS = [
  "premier-league",
  "laliga",
  "bundesliga",
  "serie-a",
  "ligue-1",
  "champions-league",
  "europa-league",
  "world-cup-qualifiers",
] as const;

const newsStatusLabels: Record<string, string> = {
  collapsed: "談判破裂",
  cancelled: "交易取消",
  staying: "留隊",
  completed: "轉會完成",
  rumour: "傳聞",
  interest: "關注",
  contact: "已接觸",
  negotiations: "談判中",
  bid: "已報價",
  agreement: "達成協議",
  here_we_go: "Here we go",
  official: "來源稱已官宣",
};

export const dynamic = "force-dynamic";

export default async function Home() {
  const [latest, matchesResult, newsNavEnabled] = await Promise.all([
    listPublishedNewsWithIntelligence({ limit: 4 }).catch(() => null),
    listAllUpcomingFixtures(40),
    isPublicNewsNavEnabled(),
  ]);

  const todayKey = taipeiDateKey(new Date());
  const matchesFreshness = evaluateMatchFreshness(
    matchesResult.lastSyncedAt,
    matchesResult.lastDataReceivedAt,
    Date.now(),
  );
  const todayLabel = formatTaipeiDateHeading(todayKey);
  const matchesLastUpdatedAt =
    matchesResult.lastDataReceivedAt ?? matchesResult.lastSyncedAt;
  const todayFixtures = matchesResult.fixtures.filter(
    (fixture) => taipeiDateKey(fixture.kickoffAt) === todayKey,
  );
  const previewFixtures =
    todayFixtures.length > 0
      ? [
          ...todayFixtures,
          ...matchesResult.fixtures.filter(
            (fixture) => taipeiDateKey(fixture.kickoffAt) !== todayKey,
          ),
        ].slice(0, 6)
      : matchesResult.fixtures.slice(0, 6);

  const hotCompetitions = HOT_COMPETITION_SLUGS.map((slug) =>
    COMPETITIONS.find((c) => c.slug === slug),
  ).filter((c): c is (typeof COMPETITIONS)[number] => Boolean(c));

  const updated = new Intl.DateTimeFormat("zh-TW", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });

  return (
    <>
      <JsonLd data={homeStructuredData} />
      <main>
        <SiteNav active="rules" />
        <header className="hero hero--home">
          <div className="hero__inner">
            <p className="eyebrow">FOOTBALL 101 · 台灣足球人</p>
            <h1>
              職業足球
              <br />
              賽制介紹
            </h1>
            <p className="hero__subtitle">
              從今日台灣時間賽程、轉會重大快訊到歐洲五大聯賽入坑指南，一站掌握職業足球大小事。
            </p>
            <div className="hero-product-bar">
              <form
                className="hero-search"
                role="search"
                action="/search"
                method="get"
              >
                <label className="sr-only" htmlFor="home-quick-search">
                  全站搜尋球隊、聯賽、賽事或新聞
                </label>
                <input
                  id="home-quick-search"
                  type="search"
                  name="q"
                  maxLength={80}
                  placeholder="搜尋球隊、聯賽、賽程或新聞（如 巴薩、Arsenal、歐冠）"
                />
                <button type="submit">搜尋</button>
              </form>
              <div className="hero-actions">
                <Link className="hero-btn hero-btn--primary" href="/matches?view=today">
                  今日賽程{todayFixtures.length > 0 ? ` (${todayFixtures.length})` : ""}
                </Link>
                <Link className="hero-btn hero-btn--ghost" href="/my-football">
                  My Football
                </Link>
                <a className="hero-btn hero-btn--ghost" href="#clubs-and-leagues">
                  入坑指南 ↓
                </a>
              </div>
            </div>
            <div className="hero__rule" aria-hidden="true">
              <span />
            </div>
          </div>
        </header>

        <section className="home-hub" aria-label="今日賽程、最新新聞與熱門賽事">
          <div className="home-matches-block">
            <div className="home-block-head">
              <div>
                <p className="eyebrow eyebrow--dark">
                  TODAY &amp; UPCOMING · 台灣時間 {todayLabel}
                </p>
                <h2>
                  {todayFixtures.length > 0
                    ? `今日焦點與近期賽事（今日 ${todayFixtures.length} 場）`
                    : "近期即將開踢"}
                </h2>
                {!matchesResult.unavailable &&
                matchesResult.readState === "ready" &&
                previewFixtures.length > 0 &&
                matchesFreshness.hintZh ? (
                  <p className="freshness-hint" role="note">
                    {matchesFreshness.hintZh}
                  </p>
                ) : null}
                {!matchesResult.unavailable &&
                matchesResult.readState === "ready" &&
                previewFixtures.length > 0 &&
                (matchesLastUpdatedAt || matchesResult.attribution) ? (
                  <p className="match-attribution">
                    {matchesLastUpdatedAt
                      ? `最後更新：${formatTaipeiDateTime(matchesLastUpdatedAt)}（台灣時間）`
                      : null}
                    {matchesLastUpdatedAt && matchesResult.attribution ? " · " : null}
                    {matchesResult.attribution}
                  </p>
                ) : null}
              </div>
              <div className="home-block-head__links">
                <Link className="digest-link" href="/matches?view=today">
                  今日賽程
                </Link>
                <Link className="digest-link" href="/matches">
                  完整比賽中心 →
                </Link>
              </div>
            </div>

            {matchesResult.readState === "disabled" ? (
              <div className="match-empty match-empty--compact">
                <strong>賽程功能尚未啟用</strong>
                <p>目前為賽制指南模式，動態賽程同步尚未開放；你仍可瀏覽五大聯賽與 13 項賽事介紹、使用全站搜尋與 My Football 本機收藏。</p>
                <div className="empty-actions">
                  <Link className="btn-secondary" href="/matches">
                    瀏覽比賽中心
                  </Link>
                  <Link className="btn-secondary" href="/my-football">
                    設定 My Football
                  </Link>
                </div>
              </div>
            ) : matchesResult.unavailable || matchesResult.readState === "error" ? (
              <div className="match-empty match-empty--compact" role="alert">
                <strong>
                  {matchesResult.unavailable
                    ? "賽程資料暫時無法載入"
                    : "賽程同步失敗或資料異常"}
                </strong>
                <p>你可以先瀏覽下方熱門聯賽入口、轉會新聞或入坑指南，稍後再重新整理。</p>
              </div>
            ) : previewFixtures.length === 0 ? (
              <div className="match-empty match-empty--compact">
                <strong>
                  {matchesResult.lastSyncedAt !== null
                    ? "此區間目前沒有排定賽事"
                    : "目前尚未有已同步的近期賽事"}
                </strong>
                <p>
                  {matchesResult.lastSyncedAt !== null
                    ? "已完成賽程同步，目前查無近期排定場次；你可以前往比賽中心查看全部 13 項賽事專頁，或先在 My Football 管理收藏。"
                    : "前往比賽中心查看 13 項賽事專頁，或先在 My Football 收藏你關注的聯賽與球隊。"}
                </p>
                <div className="empty-actions">
                  <Link className="btn-secondary" href="/matches">
                    瀏覽比賽中心
                  </Link>
                  <Link className="btn-secondary" href="/my-football">
                    設定 My Football
                  </Link>
                </div>
              </div>
            ) : (
              <div className="match-grid">
                {previewFixtures.map((fixture) => (
                  <OverviewMatchCard
                    key={fixture.id}
                    fixture={fixture}
                    highlightBadge={
                      taipeiDateKey(fixture.kickoffAt) === todayKey ? "今日" : null
                    }
                  />
                ))}
              </div>
            )}
          </div>

          <div className="home-digest" aria-label="最新新聞與熱門賽事入口">
            <div className="home-news-column">
              <p className="eyebrow eyebrow--dark">LATEST NEWS</p>
              <h2>最新足球新聞</h2>
              {!newsNavEnabled ? (
                <div className="inline-state">
                  <p>轉會與重大新聞專區正在整備中，即將推出。歡迎先瀏覽今日賽程與歐洲五大聯賽入坑指南。</p>
                </div>
              ) : !latest ? (
                <div className="inline-state" role="alert">
                  <p>新聞資料暫時無法載入，請稍後再試。</p>
                </div>
              ) : latest.articles.length === 0 ? (
                <div className="inline-state">
                  <p>目前尚無已發布內容，稍後將依來源更新。</p>
                </div>
              ) : (
                <ul className="home-news-list">
                  {latest.articles.map((item) => {
                    const outcome = item.transfer?.outcome;
                    const status =
                      outcome && outcome !== "pending"
                        ? outcome
                        : item.transfer?.status;
                    const intel =
                      latest.intelligenceByArticleId[item.id] ??
                      assessPublishedArticleIntelligence(item);
                    return (
                      <li key={item.id} className="home-news-item">
                        <div className="home-news-item__meta">
                          <span className="home-news-item__cat">
                            {item.category === "transfer"
                              ? "轉會"
                              : item.category === "personnel"
                                ? "人事"
                                : "重大新聞"}
                          </span>
                          <span className={`credibility-badge credibility-badge--${intel.grade}`}>
                            {intel.gradeLabelZh}
                          </span>
                          {status ? (
                            <span className={`status status--${status}`}>
                              {newsStatusLabels[status] ?? status}
                            </span>
                          ) : null}
                        </div>
                        <Link
                          className="home-news-item__title"
                          href={`/transfer-news/${item.id}`}
                        >
                          {item.title}
                        </Link>
                        <small>
                          {item.sources.map((s) => s.name).join("、")}（{intel.sourceCountBadgeZh}） · 台灣時間{" "}
                          <time dateTime={item.updated_at}>
                            {updated.format(new Date(item.updated_at))}
                          </time>{" "}
                          更新
                        </small>
                      </li>
                    );
                  })}
                </ul>
              )}
              {newsNavEnabled ? (
                <Link className="digest-link" href="/transfer-news#latest-news">
                  搜尋與瀏覽全部新聞 →
                </Link>
              ) : (
                <span className="digest-link digest-link--soon" aria-disabled="true">
                  新聞專區即將推出
                </span>
              )}
            </div>

            <div className="home-side-column">
              <div>
                <p className="eyebrow eyebrow--dark">POPULAR COMPETITIONS</p>
                <h2>熱門賽事入口</h2>
                <div className="digest-leagues">
                  {hotCompetitions.map((competition) => (
                    <div className="digest-league-chip" key={competition.id}>
                      <Link href={`/matches/${competition.slug}`}>
                        {competition.shortName}
                      </Link>
                      <FavoriteCompetitionButton
                        slug={competition.slug}
                        label={competition.shortName}
                        compact
                      />
                    </div>
                  ))}
                </div>
                <Link className="digest-link" href="/matches">
                  查看全部 13 項賽事 →
                </Link>
              </div>

              <MyFootballShortcutCard />
            </div>
          </div>
        </section>

        <article className="article-shell">
          <div className="guide-divider">
            <p className="eyebrow eyebrow--dark">BEGINNER&apos;S GUIDE · 新球迷入坑指南</p>
            <p className="guide-divider__copy">
              剛開始看職業足球？下方保留完整繁體中文賽制導讀，帶你一次搞懂五大聯賽、積分與歐戰規則。
            </p>
          </div>

          <section className="chapter" aria-labelledby="clubs-and-leagues">
            <div className="chapter__number" aria-hidden="true">01</div>
            <div className="chapter__content">
              <h2 id="clubs-and-leagues">俱樂部、歐洲五大聯賽及盃賽</h2>

              <p className="lead">
                歐洲五大聯賽是全世界最受矚目的五個聯賽，聯賽強度和競爭力也位居頂尖。世界盃所看到的大部分頂級球員都在歐洲五大聯賽踢球，例如法國的 Kylian Mbappé 效力於西甲皇家馬德里，Erling Haaland 則效力於英超曼城。另外也有少部分資深球星在其他地區的聯賽踢球，例如 Messi 在美職聯的邁阿密國際、C 羅在沙烏地阿拉伯聯賽的艾納斯，Neymar 則回到故鄉球會桑托斯。
              </p>

              <div className="league-grid" aria-label="歐洲五大聯賽">
                {leagues.map(([country, league], index) => (
                  <div className="league-card" key={league}>
                    <span>{String(index + 1).padStart(2, "0")}</span>
                    <p>{country}</p>
                    <strong>{league}</strong>
                  </div>
                ))}
              </div>

              <p>
                俱樂部除了參加國內聯賽，也會參加國內盃賽；部分實力堅強的豪門球隊還會參加歐洲地區的跨國賽事，俗稱「歐戰」。以巴塞隆納為例，球隊除了參加西甲（國內聯賽）、國王盃及西班牙超級盃（國內盃賽）之外，也可能參加歐冠（歐戰）。
              </p>

              <p>
                主流國內聯賽採主客場雙循環賽制，也就是一間俱樂部會跟同一聯賽的其他俱樂部踢兩場比賽：一場在自己的主場，另一場在對方的主場。以巴塞隆納為例，西甲有 20 支球隊，巴薩會跟另外 19 支球隊在一個賽季內踢 38 場聯賽，其中 19 場在主場，另外 19 場則在其他球隊的主場進行。德甲則有 18 支球隊，因此每隊一季踢 34 場。
              </p>

              <aside className="score-card" aria-label="聯賽積分計算方式">
                <div>
                  <span>勝</span>
                  <strong>3</strong>
                  <small>分</small>
                </div>
                <div>
                  <span>和</span>
                  <strong>1</strong>
                  <small>分</small>
                </div>
                <div>
                  <span>負</span>
                  <strong>0</strong>
                  <small>分</small>
                </div>
              </aside>

              <p>
                聯賽排名採積分制，賽季結束時積分最高的隊伍獲得聯賽冠軍。積分計算方式和世界盃小組賽相同：贏球拿 3 分、輸球拿 0 分、平手兩隊各拿 1 分。每場比賽也會計算「淨勝球」；假如 A 隊以 3：1 擊敗 B 隊，A 隊的淨勝球記為 +2，B 隊則記為 −2。
              </p>

              <p>
                當兩隊積分相同時，各聯賽會依自己的競賽規章決定排名；英超與德甲會先比較淨勝球，西甲則優先比較對賽成績。我印象較深的是 2022–23 賽季德甲：多特蒙德和拜仁慕尼黑最終同為 71 分，但拜仁淨勝球為 +54，多特蒙德為 +39，因此該季德甲冠軍由拜仁慕尼黑拿下。若仍無法分出高下，各聯賽還有進一步的比較方式。
              </p>

              <p>
                主流歐洲足球聯賽和籃球不同，通常沒有爭奪聯賽冠軍的季後賽；美職聯則設有季後賽。歐洲主要職業足球賽季通常從每年 8 月延續到隔年 5 月，因此會用兩個年度記錄，例如現在是 2026–27 賽季，下賽季則是 2027–28 賽季，也常簡稱為 26–27 與 27–28 賽季。
              </p>
            </div>
          </section>

          <section className="chapter chapter--europe" aria-labelledby="european-competitions">
            <div className="chapter__number" aria-hidden="true">02</div>
            <div className="chapter__content">
              <h2 id="european-competitions">歐戰</h2>

              <p className="lead">
                除了國內聯賽，UEFA（歐洲足球協會聯盟）也舉辦跨國俱樂部賽事，分別為歐洲冠軍聯賽（歐冠）、歐足總歐洲聯賽（歐霸）與歐足總協會聯賽（歐會）；其中歐冠層級最高，歐會層級最低。
              </p>

              <div className="tier-list" aria-label="歐洲俱樂部賽事層級">
                <div><span>01</span><strong>歐洲冠軍聯賽</strong><small>歐冠</small></div>
                <div><span>02</span><strong>歐足總歐洲聯賽</strong><small>歐霸</small></div>
                <div><span>03</span><strong>歐足總協會聯賽</strong><small>歐會</small></div>
              </div>

              <p>
                主流聯賽的前幾名在賽季結束後會獲得下賽季歐戰資格，其他球隊則可能需要再打資格賽。歐冠聯賽階段共有 36 支球隊，每隊會跟抽到的另外 8 支球隊各踢一場，採積分制排名。聯賽階段結束後，前 8 名直接進入 16 強；第 9 至 24 名的 16 支球隊再踢主客場兩回合附加賽，爭取剩下 8 張 16 強門票；第 25 名以後直接淘汰。
              </p>

              <div className="qualification" aria-label="歐冠聯賽階段晉級方式">
                <div className="qualification__row qualification__row--direct">
                  <strong>01—08</strong><span>直接晉級 16 強</span>
                </div>
                <div className="qualification__row">
                  <strong>09—24</strong><span>兩回合附加賽</span>
                </div>
                <div className="qualification__row qualification__row--out">
                  <strong>25—36</strong><span>淘汰</span>
                </div>
              </div>

              <p>
                歐冠 16 強到準決賽的每一輪都採主客場兩回合制，雙方在各自主場比一次，最後以兩場總比分決定晉級者；若總比分相同，第二回合結束後會進入延長賽，仍未分勝負再進行 PK 大戰。以 2025–26 賽季歐冠 16 強的巴薩（西甲）對紐卡索聯（英超）為例：首回合在紐卡索聯主場以 1：1 握手言和，次回合巴薩在主場以 7：2 取勝，最終以總比分 8：3 晉級 8 強。歐霸採相同的 8 場聯賽階段；歐會聯賽階段則是每隊 6 場，三項賽事的淘汰賽皆採相近架構。
              </p>

              <p>
                歐冠是各國國內聯賽豪門真正的戰場，他們共同角逐俗稱「大耳朵盃」的歐冠獎盃。以 2026–27 賽季已確認參賽的代表球隊為例：
              </p>

              <div className="club-list">
                {championsLeagueClubs.map(([league, clubs]) => (
                  <div key={league}>
                    <strong>{league}</strong>
                    <span>{clubs}</span>
                  </div>
                ))}
              </div>

              <p>
                其他歐洲勁旅還包括本菲卡、波圖、里斯本競技、恩荷芬與飛燕諾等球隊。
              </p>
            </div>
          </section>
        </article>
      </main>
    </>
  );
}
