export const sqlNow = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

// No implicit grant from a successful API call. A trusted authority must
// provision short-lived grants. There is no public grant/mint endpoint.
export function granted(source: string, purpose: "grant"|"access"|"model" = "grant") {
  return `EXISTS (SELECT 1 FROM pipeline_leases g WHERE g.lease_name='news-${purpose}:'||${source}
    AND length(g.owner_token)>0 AND g.expires_at>${sqlNow})`;
}

export const currentObservation = `JOIN raw_post_observations o ON o.observation_id=p.current_observation_id
  AND o.revision_id=p.current_revision_id AND o.raw_post_id=p.raw_post_id
  AND o.kind IN ('baseline','content','restored')`;
