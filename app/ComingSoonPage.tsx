import SiteNav from "./SiteNav";

type ComingSoonPageProps = {
  active: "matches" | "transfer-news";
  title: string;
};

export default function ComingSoonPage({
  active,
  title,
}: ComingSoonPageProps) {
  return (
    <main>
      <SiteNav active={active} />
      <header className="hero hero--placeholder">
        <div className="hero__inner">
          <p className="eyebrow">FOOTBALL 101 · COMING SOON</p>
          <h1>{title}</h1>
          <div className="hero__rule" aria-hidden="true">
            <span />
          </div>
        </div>
      </header>
      <section className="coming-soon" aria-label={`${title}開發狀態`}>
        <p>功能待開發，敬請期待<br />預計在賽季開始後實行此功能</p>
      </section>
    </main>
  );
}
