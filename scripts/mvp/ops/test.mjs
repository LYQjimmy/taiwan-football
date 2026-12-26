import {test} from 'node:test'
import assert from 'node:assert/strict'
import {render} from './view.mjs'
import {regressions,verifyRestore} from './checks.mjs'
const time='2026-12-23T05:00:00.000Z'
const sample={
 quota:{readonly:true,generatedAt:time,openReservations:[{}],providers:[{provider:'api_football',committed:18,limitTotal:30,overcommitted:false,counterMismatch:false}]},
 runs:{readonly:true,generatedAt:time,recorded:[{status:'partial'}],evidenceOnly:[{}]},
 grant:'disabled',match:{last_synced_at:'2026-12-22T22:00:00Z',last_data_received_at:time},
 health:{role:'internal-source-health',status:'ok',sources:[{source:'433',available:true}]}
}
test('dashboard keeps independent timestamps and does not promote historic success',()=>{
 const html=render(sample)
 for(const s of ['MOCK','18 / 30','部分完成','停用','不代表授權','22:00:00','05:00:00']) assert.ok(html.includes(s))
 assert.throws(()=>render({...sample,quota:{...sample.quota,readonly:false}}))
})
test('raw fields never enter HTML',()=>{
 const bad='<script>CANARY</script>'
 const html=render({...sample,grant:bad,runs:{...sample.runs,recorded:[{status:bad,reason:bad}]},
  quota:{...sample.quota,generatedAt:bad,providers:[{provider:'api_football',committed:bad,limitTotal:bad}]}})
 assert.doesNotMatch(html,/CANARY|<script|Bearer/i)
})
test('same fixture across two snapshots',()=>{
 const row=t=>[{fixture_id:'x',last_synced_at:t}]
 assert.deepEqual(regressions(row(time),row(time)),[])
 assert.deepEqual(regressions(row(time),row('2026-12-22T00:00:00Z')),['regression'])
 assert.deepEqual(regressions(row(time),row('2026-02-31T00:00:00Z')),['invalid'])
 assert.deepEqual(regressions(row(time),[]),['missing'])
 assert.deepEqual(regressions([],[]),['no-baseline'])
 assert.throws(()=>regressions(row(time),[...row(time),...row(time)]))
})
test('cold snapshot still exposes withdrawn item until reconciliation',()=>{
 const ok={denied:['withdrawn'],control:'known',visible:['known'],complete:true}
 for(const patch of [{visible:['known','withdrawn']},{visible:[]},{complete:false},{denied:[]},{visible:['known','known']}]){
  assert.throws(()=>verifyRestore({...ok,...patch}))
 }
 assert.equal(verifyRestore(ok),true)
})
test('dashboard omits identifiers and arbitrary HTML even in nested fields',()=>{
 const raw='CANARY<img src="https://example.invalid">'
 const html=render({...sample,quota:{...sample.quota,openReservations:[{reservationId:raw}]},
   health:{...sample.health,sources:[{source:'433',available:true,owner_token:raw}]},
   runs:{...sample.runs,evidenceOnly:[{reason:raw,runId:raw}]}})
 assert.match(html,/default-src 'none'/)
 assert.doesNotMatch(html,/CANARY|<script|<img|https?:|owner_token|reservationId/i)
})

test('UTC rollover, exhausted ledger, review counts and allowlisted guidance',()=>{
 const data={...sample,quota:{...sample.quota,quotaDay:'2026-12-31',
  providers:[{...sample.quota.providers[0],used:25,reserved:5,availableLedger:0}]},
  runs:{...sample.runs,recorded:[{status:'failed',reason:'provider_auth'}]},
  review:{events:[{conflict:1,event_id:'CANARY'}],runs:[{status:'needs_review',source_post_id:'CANARY'}]}}
 const html=render(data)
 for(const s of ['25 / 5','停止同步','2027-01-01 00:00:00 UTC','矛盾標記<b>1','核對憑證','1 / 0']) assert.ok(html.includes(s),s)
 assert.doesNotMatch(html,/CANARY/)
})
