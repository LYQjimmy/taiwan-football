import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { deployedReads } from "../../db";
import {
  EDITORIAL_CATEGORY_LABELS_ZH,
  type EditorialCategory,
} from "../../lib/editorial/guides";
import { listPublishedGuidesServer } from "../../lib/editorial/guides.server";
import { COMPETITIONS } from "../../lib/matches/catalog";
import { resolveTaiwanBroadcast } from "../../lib/matches/broadcast";
import { loadBroadcastOverridesFromD1 } from "../../lib/matches/broadcast.server";
import { formatTaipeiDateTime } from "../../lib/matches/normalize";
import {
  absoluteUrl,
  defaultOgImage,
  getRobotsMetadata,
  SITE_NAME,
} from "../../lib/seo";
import SiteNav from "../SiteNav";

export const dynamic = "force-dynamic";

const guidesUrl = absoluteUrl("/guides");
const description =
  "台灣球迷看球指南：整理歐洲五大聯賽與歐冠熬夜看球時差、合法轉播平台對照與焦點戰賽前看點專欄。";

export const metadata: Metadata = {
  title: "看球指南與專欄",
  description,
  alternates: { canonical: guidesUrl },
  robots: getRobotsMetadata(),
  openGraph: {
    type: "website",
    locale: "zh_TW",
    url: guidesUrl,
    siteName: SITE_NAME,
    title: `看球指南與專欄｜${SITE_NAME}`,
    description,
    images: [defaultOgImage("看球指南與專欄")],
  },
  twitter: {
    card: "summary_large_image",
    title: `看球指南與專欄｜${SITE_NAME}`,
    description,
    images: [absoluteUrl("/og.png")],
  },
};

type SearchParams = Record<string, string | string[] | undefined>;

const FEATURED_BROADCAST_SLUGS = [
  "premier-league",
  "champions-league",
  "laliga",
  "bundesliga",
  "serie-a",
  "ligue-1",
] as const;

export default async function GuidesIndexPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const reads = await deployedReads();
  if (reads.isFailClosed || !reads.guides) {
    notFound();
  }

  const params = await searchParams;
  const rawCat = typeof params.category === "string" ? params.category.trim() : "";
  const activeCategory: EditorialCategory | undefined =
    rawCat === "match_preview" ||
    rawCat === "late_night_guide" ||
    rawCat === "column"
      ? rawCat
      : undefined;

  const [guides, broadcastLoad] = await Promise.all([
    listPublishedGuidesServer({ category: activeCategory, readsOverride: reads }),
    loadBroadcastOverridesFromD1({ readsOverride: reads }),
  ]);
  const broadcastOverrides = broadcastLoad.overrides;
  const featuredComps = FEATURED_BROADCAST_SLUGS.map((slug) =>
    COMPETITIONS.find((c) => c.slug === slug),
  ).filter((c): c is (typeof COMPETITIONS)[number] => Boolean(c));

  return (
    <main>
      <SiteNav active="guides" />
      <header className="hero hero--matches">
        <div className="hero__inner">
          <p className="eyebrow">TAIWAN VIEWING GUIDE · 台灣看球最後一哩路</p>
          <h1>看球指南與專欄</h1>
          <p className="matches-hero__intro">
            專為台灣球迷整理的熬夜開球攻略、合法轉播平台對照與焦點大戰看點，陪你輕鬆追完五大聯賽與歐冠。
          </p>
          <div className="hero-actions">
            <Link className="hero-btn hero-btn--primary" href="/matches">
              前往比賽中心
            </Link>
            <Link className="hero-btn hero-btn--ghost" href="/my-football">
              My Football 收藏
            </Link>
          </div>
          <div className="hero__rule" aria-hidden="true">
            <span />
          </div>
        </div>
      </header>

      <div className="guides-shell">
        <section className="guides-section" aria-labelledby="guides-list-heading">
          <div className="match-list-heading">
            <div>
              <p className="eyebrow eyebrow--dark">EDITORIAL &amp; PREVIEWS</p>
              <h2 id="guides-list-heading">精選看球指南與焦點專欄</h2>
            </div>
            <nav className="guides-filter-tabs" aria-label="篩選專欄分類">
              <Link
                className={!activeCategory ? "is-active" : undefined}
                href="/guides"
              >
                全部
              </Link>
              {(
                Object.entries(EDITORIAL_CATEGORY_LABELS_ZH) as Array<
                  [EditorialCategory, string]
                >
              ).map(([cat, label]) => (
                <Link
                  key={cat}
                  className={activeCategory === cat ? "is-active" : undefined}
                  href={`/guides?category=${cat}`}
                >
                  {label}
                </Link>
              ))}
            </nav>
          </div>

          {guides.length === 0 ? (
            <div className="match-empty">
              <strong>目前此分類尚無已發布文章</strong>
              <p>請切換至其他分類或查看全部看球指南。</p>
            </div>
          ) : (
            <div className="guides-grid">
              {guides.map((guide) => (
                <article className="guide-card" key={guide.slug}>
                  <div className="guide-card__meta">
                    <span className="guide-category-pill">
                      {EDITORIAL_CATEGORY_LABELS_ZH[guide.category]}
                    </span>
                    <small>約 {guide.readingMinutes} 分鐘閱讀</small>
                    <time dateTime={guide.updatedAt}>
                      更新於 {formatTaipeiDateTime(guide.updatedAt)}
                    </time>
                  </div>
                  <h3>
                    <Link href={`/guides/${guide.slug}`}>{guide.title}</Link>
                  </h3>
                  <p className="guide-card__subtitle">{guide.subtitle}</p>
                  <p>{guide.summary}</p>
                  <div className="guide-card__footer">
                    <div className="guide-card__tags">
                      {guide.tags.map((tag) => (
                        <span key={tag}>#{tag}</span>
                      ))}
                    </div>
                    <Link className="digest-link" href={`/guides/${guide.slug}`}>
                      閱讀全文 →
                    </Link>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>

        <section
          className="guides-section"
          aria-labelledby="broadcast-table-heading"
        >
          <div className="match-list-heading">
            <div>
              <p className="eyebrow eyebrow--dark">TAIWAN LEGAL BROADCAST</p>
              <h2 id="broadcast-table-heading">台灣合法轉播平台速查（6 大主力聯賽）</h2>
            </div>
          </div>
          <div className="broadcast-table-wrap">
            <table className="broadcast-table">
              <thead>
                <tr>
                  <th>賽事</th>
                  <th>台灣參考轉播平台</th>
                  <th>注意事項</th>
                  <th>賽程入口</th>
                </tr>
              </thead>
              <tbody>
                {featuredComps.map((comp) => {
                  const broadcast = resolveTaiwanBroadcast(
                    { competitionSlug: comp.slug },
                    broadcastOverrides,
                  );
                  return (
                    <tr key={comp.id}>
                      <td>
                        <strong>{comp.shortName}</strong>
                        <small> {comp.nameZh}</small>
                      </td>
                      <td>{broadcast.fullLabelZh}</td>
                      <td>{broadcast.disclaimerZh}</td>
                      <td>
                        <Link href={`/matches/${comp.slug}`}>
                          查看賽程 →
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </main>
  );
}
