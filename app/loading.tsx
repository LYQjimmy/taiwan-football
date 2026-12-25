export default function Loading() {
  return (
    <main className="loading-page" aria-busy="true" aria-live="polite">
      <div className="loading-hero">
        <div className="loading-hero__inner">
          <div className="skeleton skeleton--eyebrow" />
          <div className="skeleton skeleton--title" />
          <div className="skeleton skeleton--subtitle" />
        </div>
      </div>
      <div className="loading-shell">
        <p className="loading-label">載入中，請稍候…</p>
        <div className="loading-grid">
          <div className="skeleton skeleton--card" />
          <div className="skeleton skeleton--card" />
          <div className="skeleton skeleton--card" />
          <div className="skeleton skeleton--card" />
        </div>
      </div>
    </main>
  );
}
