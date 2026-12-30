"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useFavorites } from "./components/useFavorites";
import { useGuidesNavEnabled, useNewsNavEnabled } from "./components/SiteNavConfig";

export type SiteNavActive =
  | "rules"
  | "leagues"
  | "matches"
  | "transfer-news"
  | "my-football"
  | "search"
  | "guides"
  | "about";

type SiteNavProps = {
  active: SiteNavActive;
};

export default function SiteNav({ active }: SiteNavProps) {
  const guideIsActive = active === "rules" || active === "leagues";
  const [menuOpen, setMenuOpen] = useState(false);
  const { totalCount } = useFavorites();
  const newsNavEnabled = useNewsNavEnabled();
  const guidesNavEnabled = useGuidesNavEnabled();

  useEffect(() => {
    if (!menuOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [menuOpen]);

  const closeMenu = () => setMenuOpen(false);

  return (
    <nav className={`site-nav${menuOpen ? " is-menu-open" : ""}`} aria-label="主要分頁">
      <div className="site-nav__inner">
        <div className="site-nav__top">
          <Link
            className="site-nav__brand"
            href="/"
            aria-label="足球入門首頁"
            onClick={closeMenu}
          >
            FOOTBALL 101
          </Link>
          <div className="site-nav__mobile-actions">
            <Link
              className={`site-nav__mobile-search${active === "search" ? " is-active" : ""}`}
              href="/search"
              aria-label="前往全站搜尋"
              onClick={closeMenu}
            >
              搜尋
            </Link>
            <button
              type="button"
              className="site-nav__toggle"
              aria-expanded={menuOpen}
              aria-controls="site-nav-links"
              aria-label={menuOpen ? "關閉導覽選單" : "開啟導覽選單"}
              onClick={() => setMenuOpen((prev) => !prev)}
            >
              {menuOpen ? "關閉 ✕" : "選單 ☰"}
            </button>
          </div>
        </div>

        <div
          id="site-nav-links"
          className={`site-nav__links${menuOpen ? " is-open" : ""}`}
        >
          <Link
            className={active === "matches" ? "is-active" : undefined}
            href="/matches"
            aria-current={active === "matches" ? "page" : undefined}
            onClick={closeMenu}
          >
            比賽中心
          </Link>
          {newsNavEnabled ? (
            <Link
              className={active === "transfer-news" ? "is-active" : undefined}
              href="/transfer-news"
              aria-current={active === "transfer-news" ? "page" : undefined}
              onClick={closeMenu}
            >
              轉會&amp;重大新聞
            </Link>
          ) : (
            <span className="site-nav__disabled" aria-disabled="true" title="新聞功能即將推出">
              轉會新聞 <small className="site-nav__soon">即將推出</small>
            </span>
          )}
          <Link
            className={active === "my-football" ? "is-active" : undefined}
            href="/my-football"
            aria-current={active === "my-football" ? "page" : undefined}
            onClick={closeMenu}
          >
            My Football
            {totalCount > 0 ? (
              <span className="site-nav__badge" aria-label={`已收藏 ${totalCount} 項`}>
                {totalCount}
              </span>
            ) : null}
          </Link>
          <Link
            className={active === "search" ? "is-active" : undefined}
            href="/search"
            aria-current={active === "search" ? "page" : undefined}
            onClick={closeMenu}
          >
            全站搜尋
          </Link>
          {guidesNavEnabled ? (
            <Link
              className={active === "guides" ? "is-active" : undefined}
              href="/guides"
              aria-current={active === "guides" ? "page" : undefined}
              onClick={closeMenu}
            >
              看球指南
            </Link>
          ) : null}
          <details className="site-nav__group">
            <summary className={guideIsActive ? "is-active" : undefined}>
              新球迷入坑指南
            </summary>
            <div className="site-nav__submenu">
              <Link
                className={active === "rules" ? "is-active" : undefined}
                href="/"
                aria-current={active === "rules" ? "page" : undefined}
                onClick={closeMenu}
              >
                職業足球賽制介紹
              </Link>
              <Link
                className={active === "leagues" ? "is-active" : undefined}
                href="/leagues"
                aria-current={active === "leagues" ? "page" : undefined}
                onClick={closeMenu}
              >
                五大聯賽介紹
              </Link>
            </div>
          </details>
          <Link
            className={active === "about" ? "is-active" : undefined}
            href="/about"
            aria-current={active === "about" ? "page" : undefined}
            onClick={closeMenu}
          >
            關於我
          </Link>
        </div>
      </div>
    </nav>
  );
}
