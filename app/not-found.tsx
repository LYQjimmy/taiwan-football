import type { Metadata } from "next";
import Link from "next/link";
import SiteNav from "./SiteNav";

export const metadata: Metadata = {
  title: "找不到頁面",
  description: "此頁面不存在，請返回足球入門首頁或五大聯賽介紹。",
  robots: {
    index: false,
    follow: false,
    nocache: true,
  },
};

export default function NotFound() {
  return (
    <main>
      <SiteNav active="rules" />
      <header className="hero">
        <div className="hero__inner">
          <p className="eyebrow">404</p>
          <h1>找不到頁面</h1>
          <div className="hero__rule" aria-hidden="true">
            <span />
          </div>
        </div>
      </header>

      <article className="article-shell">
        <section className="chapter" aria-labelledby="not-found-help">
          <div className="chapter__number" aria-hidden="true">404</div>
          <div className="chapter__content">
            <h2 id="not-found-help">這個網址沒有內容</h2>
            <p className="lead">
              你可以返回<Link href="/">職業足球賽制介紹</Link>，或前往
              <Link href="/leagues">五大聯賽介紹</Link>繼續閱讀。
            </p>
          </div>
        </section>
      </article>
    </main>
  );
}
