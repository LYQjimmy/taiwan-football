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

export function allowedEdition(article: {source:string;sources:{name:string}[]}) {
  return article.source === "433" && article.sources.length > 0 &&
    article.sources.every(s=>s.name==="433");
}
