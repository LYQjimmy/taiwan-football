export const sqlNow = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

// No implicit grant from a successful API call. A trusted authority must
// provision short-lived grants. There is no public grant/mint endpoint.
export function granted(source: string) {
  return `EXISTS (SELECT 1 FROM pipeline_leases g WHERE g.lease_name='news-grant:'||${source}
    AND length(g.owner_token)>0 AND g.expires_at>${sqlNow})`;
}

// The observation's child capability is created once, in its cutover batch.
// Neither a renewed parent nor a replacement owner can mint it on a read.
export const observationGrant = `EXISTS (SELECT 1 FROM pipeline_leases bound
  JOIN pipeline_leases live ON live.lease_name='news-grant:'||p.source AND live.owner_token=bound.owner_token
  WHERE bound.lease_name='news-observation:'||p.current_observation_id
    AND length(bound.owner_token)>0 AND bound.expires_at>${sqlNow} AND live.expires_at>${sqlNow})`;

export const modelGrant = `EXISTS (SELECT 1 FROM pipeline_leases model
  JOIN pipeline_leases bound ON bound.lease_name='news-observation:'||p.current_observation_id
    AND bound.owner_token=model.owner_token
  WHERE model.lease_name='news-model:'||p.source AND model.expires_at>${sqlNow})`;

export const currentObservation = `JOIN raw_post_observations o ON o.observation_id=p.current_observation_id
  AND o.revision_id=p.current_revision_id AND o.raw_post_id=p.raw_post_id
  AND o.kind IN ('baseline','content','restored') AND ${observationGrant}`;
