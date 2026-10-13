import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import {
  COMPETITION_CATEGORIES,
  COMPETITIONS,
} from "../../lib/matches/catalog";
import { absoluteUrl, getRobotsMetadata, SITE_NAME } from "../../lib/seo";
import SiteNav from "../SiteNav";

const matchesUrl = absoluteUrl("/matches");
const description = "瀏覽五大聯賽、三大歐洲俱樂部賽事與歐洲國家聯賽的未來賽程。";

const inactiveNationalTeamCompetitions = [
  {
    shortName: "歐國盃",
    name: "UEFA European Championship",
    logoUrl: "https://media.api-sports.io/football/leagues/4.png",
  },
  {
    shortName: "美洲盃",
    name: "Copa América",
    logoUrl: "https://media.api-sports.io/football/leagues/9.png",
  },
  {
    shortName: "亞洲盃",
    name: "AFC Asian Cup",
    logoUrl: "https://media.api-sports.io/football/leagues/7.png",
  },
  {
    shortName: "世界盃資格賽",
    name: "FIFA World Cup Qualifiers",
    logoUrl: "https://media.api-sports.io/football/leagues/1.png",
  },
] as const;

export const metadata: Metadata = {
  title: "比賽中心",
  description,
  alternates: { canonical: matchesUrl },
  robots: getRobotsMetadata(),
  openGraph: {
    type: "website",
    locale: "zh_TW",
    url: matchesUrl,
    siteName: SITE_NAME,
    title: `比賽中心｜${SITE_NAME}`,
    description,
  },
  twitter: {
    card: "summary",
    title: `比賽中心｜${SITE_NAME}`,
    description,
  },
};

export default function MatchesPage() {
  return (
    <main>
      <SiteNav active="matches" />
      <header className="hero hero--matches">
        <div className="hero__inner">
          <p className="eyebrow">FOOTBALL 101 · MATCH CENTRE</p>
          <h1>比賽中心</h1>
          <p className="matches-hero__intro">
            選擇賽事，查看接下來的比賽日期與台灣開賽時間。
          </p>
          <div className="hero__rule" aria-hidden="true">
            <span />
          </div>
        </div>
      </header>

      <div className="matches-shell">
        {COMPETITION_CATEGORIES.map((category, categoryIndex) => (
          <section className="competition-section" key={category.id}>
            <div className="competition-section__heading">
              <span>{String(categoryIndex + 1).padStart(2, "0")}</span>
              <h2>{category.label}</h2>
            </div>
            <div className="competition-grid">
              {COMPETITIONS.filter(
                (competition) => competition.category === category.id,
              ).map((competition) => (
                <Link
                  className="competition-card"
                  href={`/matches/${competition.slug}`}
                  key={competition.id}
                >
                  <span className="competition-card__logo">
                    <Image
                      alt=""
                      aria-hidden="true"
                      height={64}
                      src={competition.logoUrl}
                      unoptimized
                      width={64}
                    />
                  </span>
                  <span className="competition-card__copy">
                    <strong>{competition.shortName}</strong>
                    <small>{competition.name}</small>
                  </span>
                  <span className="competition-card__arrow" aria-hidden="true">
                    ↗
                  </span>
                </Link>
              ))}
              {category.id === "national_team"
                ? inactiveNationalTeamCompetitions.map((competition) => (
                    <button
                      aria-disabled="true"
                      className="competition-card competition-card--disabled"
                      disabled
                      key={competition.shortName}
                      type="button"
                    >
                      <span className="competition-card__logo">
                        <Image
                          alt=""
                          aria-hidden="true"
                          height={64}
                          src={competition.logoUrl}
                          unoptimized
                          width={64}
                        />
                      </span>
                      <span className="competition-card__copy">
                        <strong>{competition.shortName}</strong>
                        <small>{competition.name}</small>
                      </span>
                      <span className="competition-card__arrow" aria-hidden="true">
                        —
                      </span>
                    </button>
                  ))
                : null}
            </div>
          </section>
        ))}
      </div>
    </main>
  );
}
