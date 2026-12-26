// Offline presentation of the existing #27 snapshot contract. No DB or network.
const count = n => Number.isSafeInteger(n) && n >= 0 ? String(n) : '未知'
const utc = s => typeof s === 'string' && Number.isFinite(Date.parse(s))
  ? new Date(s).toISOString().replace('T',' ').slice(0,19) + ' UTC' : '未知'
const label = (map,k) => typeof k === 'string' && Object.hasOwn(map,k) ? map[k] : '未知'
export function render({quota,runs,health,grant,match,review}) {
  if (quota?.readonly !== true || runs?.readonly !== true ||
      ![quota.providers,quota.openReservations,runs.recorded,runs.evidenceOnly].every(Array.isArray))
    throw Error('Expected read-only snapshots')
  const provider = quota.providers.find(p=>p?.provider==='api_football')
  const row = runs.recorded[0]
  const status = label({succeeded:'完成',failed:'失敗',partial:'部分完成',incomplete:'未完成'},row?.status)
  const midnight = /^\d{4}-\d\d-\d\d$/.test(quota.quotaDay) ? Date.parse(quota.quotaDay+'T00:00:00Z') : NaN
  const reset = Number.isFinite(midnight) && new Date(midnight).toISOString().startsWith(quota.quotaDay)
    ? utc(new Date(midnight+86400000).toISOString()) : '未知'
  const risk = provider?.counterMismatch || provider?.overcommitted || provider?.availableLedger <= 0 && Number.isSafeInteger(provider?.availableLedger)
  const advice = label({
    provider_auth:'核對憑證與來源授權',provider_permission:'核對已授權的賽季及用途',
    quota_rate_limited:'等待限流解除',quota_provider_exhausted:'等待日額重置',
    provider_timeout:'核對最近成功時間',provider_network:'檢查網路連線',
    provider_invalid_response:'核對回應格式',provider_5xx:'檢查上游服務狀態'
  },row?.reason)
  const cards = [
    ['API-Football 已承諾 / 上限',count(provider?.committed)+' / '+count(provider?.limitTotal)],
    ['帳本用量 / 保留額', count(provider?.used)+' / '+count(provider?.reserved)],
    ['帳本餘額（未扣安全緩衝）',count(provider?.availableLedger)],
    ['直申方案下次重置',reset],
    ['額度處置',risk?'停止同步並核對用量':Number.isSafeInteger(provider?.availableLedger)?'送出前仍須通過配額檢查':'未知，維持停用'],
    ['未結預留',count(quota.openReservations.length)],
    ['配額帳本', provider?.counterMismatch || provider?.overcommitted ? '異常' :
      provider?.counterMismatch===false && provider?.overcommitted===false ? '未標記異常':'未知'],
    ['最近一筆同步',status],
    ['最近完成時間',utc(row?.completedAt)],
    ['最近故障處理',row?.status==='succeeded'?'無需處理':advice],
    ['完整同步時間',utc(match?.last_synced_at)],
    ['收到資料時間',utc(match?.last_data_received_at)],
    ['無執行紀錄的異常',count(runs.evidenceOnly.length)],
    ['新聞管線',label({disabled:'停用',expired:'已過期',revoked:'已撤權',pending:'待確認'},grant)],
    ['433 待審事件（首 50 筆）',count(review?.events?.length)],
    ['其中有矛盾標記',Array.isArray(review?.events)?count(review.events.filter(e=>e.conflict===1).length):'未知'],
    ['433 待審 / 待重試工作（首 50 筆）',Array.isArray(review?.runs)?
      count(review.runs.filter(r=>r.status==='needs_review').length)+' / '+count(review.runs.filter(r=>r.status==='retryable').length):'未知'],
    ['433 歷史健康',health?.role==='internal-source-health' && health.status==='ok' &&
      Array.isArray(health.sources) && health.sources.some(s=>s?.source==='433' && s.available===true)
      ? '曾成功（不代表授權）':'無成功證據']
  ]
  return `<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'">
<title>台灣足球人｜維運快照</title><style>
body{margin:5vw auto;max-width:1000px;padding:0 4vw;font:16px/1.6 system-ui;background:#102431;color:#e2eff7}
main{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(260px,100%),1fr));gap:14px}
section{padding:20px;background:#19384b;border-radius:8px;border-top:3px solid #5ad7bf}
b{display:block;font-size:20px;color:white;margin-top:8px}strong{color:#ffc891}small{color:#8be5d3}
</style><small>台灣足球人 ／ 維運交班</small><h1>營運快照</h1><strong>MOCK · 合成資料</strong>
<p>配額 ${utc(quota.generatedAt)}　診斷 ${utc(runs.generatedAt)}</p>
<main>${cards.map(([k,v])=>'<section>'+k+'<b>'+v+'</b></section>').join('')}</main>
<p>只讀快照。停用期間不應自動重試，完整同步與收到資料時間須分別判讀。</p></html>`
}
