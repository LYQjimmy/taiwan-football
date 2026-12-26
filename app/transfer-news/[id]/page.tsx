import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getPublishedNewsArticle } from "../../../lib/news/public.server";
import { absoluteUrl, getRobotsMetadata, SITE_NAME } from "../../../lib/seo";
import SiteNav from "../../SiteNav";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ id: string }> };

const statusLabels: Record<string, string> = {
  collapsed: "談判破裂", cancelled: "交易取消", staying: "留隊", completed: "轉會完成",
  rumour: "傳聞", interest: "關注", contact: "已接觸", negotiations: "談判中",
  bid: "已報價", agreement: "達成協議", here_we_go: "Here we go", official: "來源稱已官宣",
};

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
    openGraph: { type: "article", locale: "zh_TW", url, siteName: SITE_NAME, title: article.title, description: article.summary, publishedTime: article.published_at, modifiedTime: article.updated_at },
  };
}

export default async function NewsDetailPage({ params }: Props) {
  const { id } = await params;
  const article = await getPublishedNewsArticle(id).catch(() => null);
  if (!article) notFound();
  return (
    <main>
      <SiteNav active="transfer-news" />
      <header className="hero hero--news-detail"><div className="hero__inner">
        <p className="eyebrow">{article.category === "transfer" ? "TRANSFER" : "MAJOR NEWS"}</p>
        <h1>{article.title}</h1><div className="hero__rule"><span /></div>
      </div></header>
      <article className="news-detail">
        <Link className="news-back" href="/transfer-news">← 回到轉會＆重大新聞</Link>
        <p className="news-detail__lead">{article.summary}</p>
        {article.transfer ? <dl className="transfer-facts">
          <div><dt>{article.transfer.outcome && article.transfer.outcome !== "pending" ? "曾達進度" : "目前狀態"}</dt><dd>{statusLabels[article.transfer.status ?? ""] ?? article.transfer.status ?? "未標示"}</dd></div>
          <div><dt>原球隊</dt><dd>{article.transfer.from_club ?? "來源未提及"}</dd></div>
          <div><dt>目標球隊</dt><dd>{article.transfer.to_club ?? "來源未提及"}</dd></div>
          <div><dt>結果</dt><dd>{statusLabels[article.transfer.outcome ?? ""] ?? article.transfer.outcome ?? "進行中"}</dd></div>
        </dl> : null}
        <section className="news-sources"><h2>消息來源</h2>
          <p>{new Set(article.sources.map((source) => source.name)).size <= 1 ? "目前僅有單一來源，尚未經其他來源獨立確認。" : "僅整理所列來源的陳述，不代表多方獨立確認。"}</p>
          {article.sources.map((source) => <a key={`${source.name}-${source.permalink}`} href={source.permalink} target="_blank" rel="noopener noreferrer">{source.name} Instagram 原文 ↗</a>)}
        </section>
        <p className="news-disclaimer">本文只整理來源明確陳述的資訊，不包含戰術影響分析；消息狀態可能隨後續來源更新。內容僅代表所列來源的說法，不代表多方獨立確認。</p>
      </article>
    </main>
  );
}
