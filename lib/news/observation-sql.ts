export const sqlNow = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

// Accept only canonical UTC milliseconds, as issued by Date.toISOString().
// Round-trip with a modifier to reject impossible dates before comparing TEXT.
export function liveExpiry(alias?: string) {
  const time = alias ? alias + ".expires_at" : "expires_at";
  return `COALESCE((${time} > ${sqlNow} AND ${time} = strftime('%Y-%m-%dT%H:%M:%fZ',${time},'+0 seconds')),0)`;
}

// No implicit grant from a successful API call. A trusted authority must
// provision short-lived grants. There is no public grant/mint endpoint.
export function granted(source: string) {
  return `EXISTS (SELECT 1 FROM pipeline_leases g WHERE g.lease_name='news-grant:'||${source}
    AND length(g.owner_token)>0 AND ${liveExpiry("g")})`;
}

// The observation's child capability is created once, in its cutover batch.
// Neither a renewed parent nor a replacement owner can mint it on a read.
export const observationGrant = `EXISTS (SELECT 1 FROM pipeline_leases bound
  JOIN pipeline_leases live ON live.lease_name='news-grant:'||p.source AND live.owner_token=bound.owner_token
  WHERE bound.lease_name='news-observation:'||p.current_observation_id
    AND length(bound.owner_token)>0 AND ${liveExpiry("bound")} AND ${liveExpiry("live")})`;

export const modelGrant = `EXISTS (SELECT 1 FROM pipeline_leases model
  JOIN pipeline_leases bound ON bound.lease_name='news-observation:'||p.current_observation_id
    AND bound.owner_token=model.owner_token
  WHERE model.lease_name='news-model:'||p.source AND ${liveExpiry("model")})`;

export const currentObservation = `JOIN raw_post_observations o ON o.observation_id=p.current_observation_id
  AND o.revision_id=p.current_revision_id AND o.raw_post_id=p.raw_post_id
  AND o.kind IN ('baseline','content','restored') AND ${observationGrant}`;

// Same input contract for selection, task lookup, dispatch and commit.
export const modelInput = `JOIN raw_post_revisions r ON r.revision_id=p.current_revision_id
  AND r.raw_post_id=p.raw_post_id AND p.content_hash=r.content_hash
  AND p.unavailable_at IS NULL AND r.unavailable_at IS NULL
  AND p.caption_raw IS r.caption_raw AND p.source_published_at=r.source_published_at
  ${currentObservation}
  JOIN pipeline_leases g ON g.lease_name='news-grant:'||p.source
    AND ${liveExpiry("g")} AND ${modelGrant}`;
