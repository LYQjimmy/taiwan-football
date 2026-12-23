// Offline evidence checks only. No change to grants, balances or snapshots.
function index(rows,key){
  if (!Array.isArray(rows)) throw Error('missing snapshot')
  const map=new Map()
  for (const r of rows){
    const id=r?.[key]
    if(typeof id!=='string'||!id.trim()||map.has(id)) throw Error('invalid or duplicate identifier')
    map.set(id,r)
  }
  return map
}
export function regressions(previous,current){
  const a=index(previous,'fixture_id'), b=index(current,'fixture_id')
  const out=[]
  for(const [key,old] of a){
    const next=b.get(key)
    const time=v=>typeof v==='string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(v)
      && Number.isFinite(Date.parse(v)) && new Date(v).toISOString()===v.replace(/(T\d\d:\d\d:\d\d)Z$/, '$1.000Z')
      ? Date.parse(v):NaN
    if(!next) out.push('missing')
    else if(!Number.isFinite(time(old.last_synced_at)) || !Number.isFinite(time(next.last_synced_at))) out.push('invalid')
    else if(time(next.last_synced_at)<time(old.last_synced_at)) out.push('regression')
  }
  if(!a.size) out.push('no-baseline')
  return out
}
// Compare a trusted post-backup deny list against the restored, isolated public view.
// Require one known-visible control to distinguish successful denial from an outage.
export function verifyRestore({denied,visible,control,complete}){
  if(complete!==true || !Array.isArray(denied) || !denied.length || !Array.isArray(visible))
    throw Error('incomplete recovery evidence')
  const ids=list=>index(list.map(id=>({id})),'id')
  const blocked=ids(denied), publicIds=ids(visible)
  if(!publicIds.has(control)||blocked.has(control)) throw Error('positive control failed')
  for(const id of blocked.keys()) if(publicIds.has(id))throw Error('revoked content visible')
  return true
}
