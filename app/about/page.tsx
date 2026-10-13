import type { Metadata } from "next";
import { absoluteUrl, getRobotsMetadata, SITE_NAME } from "../../lib/seo";
import SiteNav from "../SiteNav";

const aboutUrl = absoluteUrl("/about");
const description =
  "認識台灣足球人的網站創作者、架站初衷與聯絡方式。";

export const metadata: Metadata = {
  title: "關於我",
  description,
  alternates: { canonical: aboutUrl },
  robots: getRobotsMetadata(),
  openGraph: {
    type: "website",
    locale: "zh_TW",
    url: aboutUrl,
    siteName: SITE_NAME,
    title: `關於我｜${SITE_NAME}`,
    description,
  },
  twitter: {
    card: "summary",
    title: `關於我｜${SITE_NAME}`,
    description,
  },
};

export default function AboutPage() {
  return (
    <main>
      <SiteNav active="about" />
      <header className="hero hero--about">
        <div className="hero__inner">
          <p className="eyebrow">ABOUT FOOTBALLMAN.TW</p>
          <h1>關於我</h1>
          <div className="hero__rule" aria-hidden="true">
            <span />
          </div>
        </div>
      </header>
      <article className="about-shell">
        <section className="about-section">
          <p className="eyebrow eyebrow--dark">01 · INTRODUCTION</p>
          <h2>自我介紹</h2>
          <p>大家好我是來自宜蘭的足球愛好者，目前是115學年度的大一新生。歡迎大家跟我一起追球!我是巴塞隆納的球迷</p>
        </section>
        <section className="about-section">
          <p className="eyebrow eyebrow--dark">02 · WHY THIS WEBSITE</p>
          <h2>為什麼要架這個網站</h2>
          <p>這個網站是我暑假的一個小小的專題實作，雖然大部分都是AI做的(新球迷入坑指南全部的文案都是我自己打的喔!)。目前功能非常陽春，之後會陸續上線其他功能。我的終極目標是打造一個台灣足球迷專用的網站，會有比賽資訊、轉會新聞等功能，當然不僅僅只有這些。總而言之歡迎大家收藏我的網站，我的網站一定會越做越好的!</p>
        </section>
        <section className="about-section about-section--contact" aria-label="聯絡方式與其他資訊">
          <p><strong>聯絡方式:</strong>有任何有關網站的問題歡迎私訓我!(請不要騷擾)</p>
          <p><strong>IG:</strong> @li.yan.qing</p>
          <p><strong>LINE ID:</strong> ji970802</p>
          <p><strong>其他資訊:</strong></p>
          <p><strong>官方IG帳號:</strong>台灣足球人 @footballman.tw</p>
        </section>
      </article>
    </main>
  );
}
