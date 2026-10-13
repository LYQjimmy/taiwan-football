import Link from "next/link";

type SiteNavProps = {
  active: "rules" | "leagues" | "matches" | "transfer-news" | "about";
};

export default function SiteNav({ active }: SiteNavProps) {
  const guideIsActive = active === "rules" || active === "leagues";

  return (
    <nav className="site-nav" aria-label="主要分頁">
      <div className="site-nav__inner">
        <Link className="site-nav__brand" href="/" aria-label="足球入門首頁">
          FOOTBALL 101
        </Link>
        <div className="site-nav__links">
          <Link
            className={active === "matches" ? "is-active" : undefined}
            href="/matches"
            aria-current={active === "matches" ? "page" : undefined}
          >
            比賽中心
          </Link>
          <Link
            className={active === "transfer-news" ? "is-active" : undefined}
            href="/transfer-news"
            aria-current={active === "transfer-news" ? "page" : undefined}
          >
            轉會&amp;重大新聞
          </Link>
          <details className="site-nav__group">
            <summary className={guideIsActive ? "is-active" : undefined}>
              新球迷入坑指南
            </summary>
            <div className="site-nav__submenu">
              <Link
                className={active === "rules" ? "is-active" : undefined}
                href="/"
                aria-current={active === "rules" ? "page" : undefined}
              >
                職業足球賽制介紹
              </Link>
              <Link
                className={active === "leagues" ? "is-active" : undefined}
                href="/leagues"
                aria-current={active === "leagues" ? "page" : undefined}
              >
                五大聯賽介紹
              </Link>
            </div>
          </details>
          <Link
            className={active === "about" ? "is-active" : undefined}
            href="/about"
            aria-current={active === "about" ? "page" : undefined}
          >
            關於我
          </Link>
        </div>
      </div>
    </nav>
  );
}
