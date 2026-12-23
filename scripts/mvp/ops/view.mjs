// Offline presentation of the existing #27 snapshot contract. No DB or network.
const count = n => Number.isSafeInteger(n) && n >= 0 ? String(n) : '未知'
const utc = s => typeof s === 'string' && Number.isFinite(Date.parse(s))
  ? new Date(s).toISOString().replace('T',' ').slice(0,19) + ' UTC' : '未知'
const label = (map,k) => typeof k === 'string' && Object.hasOwn(map,k) ? map[k] : '未知'
export function render({quota,runs,health,grant,match}) {
  if (quota?.readonly !== true || runs?.readonly !== true ||
      ![quota.providers,quota.openReservations,runs.recorded,runs.evidenceOnly].every(Array.isArray))
    throw Error('Expected read-only snapshots')
  const provider = quota.providers.find(p=>p?.provider==='api_football')
  const row = runs.recorded[0]
  const status = label({succeeded:'完成',failed:'失敗',partial:'部分完成',incomplete:'未完成'},row?.status)
  const cards = [
    ['API-Football 已承諾 / 上限',count(provider?.committed)+' / '+count(provider?.limitTotal)],
    ['未結預留',count(quota.openReservations.length)],
    ['配額帳本', provider?.counterMismatch || provider?.overcommitted ? '異常' :
      provider?.counterMismatch===false && provider?.overcommitted===false ? '未標記異常':'未知'],
    ['最近一筆同步',status],
    ['完整同步時間',utc(match?.last_synced_at)],
    ['收到資料時間',utc(match?.last_data_received_at)],
    ['無執行紀錄的異常',count(runs.evidenceOnly.length)],
    ['新聞管線',label({disabled:'停用',expired:'已過期',revoked:'已撤權',pending:'待確認'},grant)],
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
