import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { listPublishedNews, type PublicNewsArticle } from "../../lib/news/public.server";
import { absoluteUrl, getRobotsMetadata, SITE_NAME } from "../../lib/seo";
import SiteNav from "../SiteNav";

export const dynamic = "force-dynamic";

const transferNewsUrl = absoluteUrl("/transfer-news");
const description = "整理 Fabrizio Romano 與 433 的轉會動態及重大足球新聞，保留來源、區分消息進度。";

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

function NewsCard({ article }: { article: PublicNewsArticle }) {
  const outcome = article.transfer?.outcome;
  const status = outcome && outcome !== "pending" ? outcome : article.transfer?.status;
  return (
    <article className="news-card">
      <div className="news-card__meta">
        <span>{article.category === "transfer" ? "轉會" : article.category === "personnel" ? "人事" : "重大新聞"}</span>
        <time dateTime={article.published_at}>{date(article.published_at)}</time>
      </div>
      <h2><Link href={`/transfer-news/${article.id}`}>{article.title}</Link></h2>
      <p>{article.summary}</p>
      <div className="news-card__footer">
        <span>來源：{article.sources.map((source) => source.name === "fabriziorom" ? "Fabrizio Romano" : "433").join("、") || article.source}</span>
        {status ? <strong className={`status status--${status}`}>{statusLabels[status] ?? status}</strong> : null}
      </div>
    </article>
  );
}

export default async function TransferNewsPage() {
  let articles: PublicNewsArticle[] = [];
  let unavailable = false;
  try {
    articles = (await listPublishedNews({ limit: 18 })).articles;
  } catch {
    unavailable = true;
  }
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
          <div className="news-source-block">
            <p>新聞來源:羅馬諾、433</p>
            <div className="news-source-list">
              <a className="news-source-profile" href="https://www.instagram.com/fabriziorom/" target="_blank" rel="noopener noreferrer" aria-label="在 Instagram 查看羅馬諾 @fabriziorom">
                <Image className="news-source-avatar" src="https://upload.wikimedia.org/wikipedia/commons/thumb/a/a1/Fabrizio_Romano_in_San_Mam%C3%A9s_%28cropped%29.jpg/250px-Fabrizio_Romano_in_San_Mam%C3%A9s_%28cropped%29.jpg" alt="羅馬諾" width={56} height={56} unoptimized />
                <span><strong>羅馬諾</strong><small>@fabriziorom</small></span>
              </a>
              <a className="news-source-profile" href="https://www.instagram.com/433/" target="_blank" rel="noopener noreferrer" aria-label="在 Instagram 查看 433 @433">
                <Image className="news-source-avatar news-source-avatar--433" src="https://upload.wikimedia.org/wikipedia/commons/thumb/2/2a/433_logo.svg/250px-433_logo.svg.png" alt="433" width={56} height={56} unoptimized />
                <span><strong>433</strong><small>@433</small></span>
              </a>
            </div>
          </div>
        </div>
        {unavailable ? (
          <div className="news-state"><strong>新聞資料暫時無法載入</strong><p>既有網站其他功能不受影響，請稍後再試。</p></div>
        ) : articles.length === 0 ? (
          <div className="news-state"><strong>新聞正在整理中</strong><p>目前尚無已發布內容</p></div>
        ) : <div className="news-grid">{articles.map((article) => <NewsCard key={article.id} article={article} />)}</div>}
      </section>
    </main>
  );
}
