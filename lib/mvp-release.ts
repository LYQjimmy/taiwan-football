export type MatchRelease = {
  MVP_STAGE?: string;
  MVP_MATCHES_SYNC?: string;
  MVP_MATCHES_GRANT_REF?: string;
  MVP_MATCHES_GRANT_UNTIL?: string;
};

export function matchGrant(env: MatchRelease, now = Date.now()) {
  if (env.MVP_STAGE !== "production" || env.MVP_MATCHES_SYNC !== "api-football" ||
      !/^[A-Za-z0-9_-]{6,80}$/.test(env.MVP_MATCHES_GRANT_REF ?? "")) return false;
  const end = Date.parse(env.MVP_MATCHES_GRANT_UNTIL ?? "");
  return Number.isFinite(end) && end > now && new Date(end).toISOString() === env.MVP_MATCHES_GRANT_UNTIL;
}

const PROHIBITED_PUBLIC_SOURCES = new Set([
  "fabriziorom",
  "fabrizio_romano",
  "fabrizio-romano",
  "fabrizioromano",
]);

export function allowedEdition(
  article: { source: string; sources: { name: string }[] },
  mode: "433" | "multi-source" = "433",
) {
  if (!article.sources || article.sources.length === 0) return false;
  if (
    PROHIBITED_PUBLIC_SOURCES.has(article.source.toLowerCase()) ||
    article.sources.some((s) => PROHIBITED_PUBLIC_SOURCES.has(s.name.toLowerCase()))
  ) {
    return false;
  }
  if (mode === "multi-source") {
    return true;
  }
  return (
    article.source === "433" &&
    article.sources.every((s) => s.name === "433")
  );
}
