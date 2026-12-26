"use client";

import Link from "next/link";
import SiteNav from "./SiteNav";

export default function GlobalError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <main>
      <SiteNav active="rules" />
      <header className="hero hero--placeholder">
        <div className="hero__inner">
          <p className="eyebrow">FOOTBALL 101 · TEMPORARY ERROR</p>
          <h1>頁面暫時發生異常</h1>
          <div className="hero__rule" aria-hidden="true">
            <span />
          </div>
        </div>
      </header>
      <section className="matches-shell">
        <div className="match-empty" role="alert">
          <strong>無法完成這次頁面載入</strong>
          <p>
            這通常是暫時性的連線或資料讀取問題。你可以重試一次，或先前往比賽中心與首頁瀏覽其他內容。
          </p>
          <div className="empty-actions">
            <button type="button" className="btn-primary" onClick={() => reset()}>
              重新載入頁面
            </button>
            <Link className="btn-secondary" href="/">
              返回首頁
            </Link>
            <Link className="btn-secondary" href="/matches">
              前往比賽中心
            </Link>
          </div>
        </div>
      </section>
    </main>
  );
}
