import assert from "node:assert/strict";
import {startHarness} from "../../tests/matches/support/harness.mjs";
import {site,migrate,seedMatches,localService} from "./local.mjs";
import {mkdir, mkdtemp, writeFile} from "node:fs/promises";
import {render} from "./ops/view.mjs";

const app=await site({MVP_STAGE:"staging",MVP_MATCHES_READ:"enabled"});
try {
  const harness=await startHarness(["drift","diagnostics","quotaDashboard","alertRules"]);
  try {
    const {drift,diagnostics,quotaDashboard,alertRules}=harness.modules;
    const database=app.db;
    await migrate(database);
    assert.deepEqual(await drift.detectFixtureDrift({database}),[]);
    await seedMatches(database); // no tail or successful run row
    const records=await drift.detectFixtureDrift({database});
    assert.equal(records.length,1);
    assert.equal(records[0].kind,"partial_write_no_state");
    const runs=await diagnostics.diagnoseSyncRuns({database});
    assert.equal(runs.readonly,true);
    const dashboard=await quotaDashboard.getQuotaDashboard({database});
    assert.equal(dashboard.readonly,true);
    assert.equal(dashboard.openReservations.length,0);
    // Only read from this ephemeral Miniflare instance. No remote snapshot input.
    async function read(path) {
      const response=await fetch(new URL(path,app.url),{redirect:"error"});
      assert.equal(response.status,200);
      return response.json();
    }
    const match=await read("/api/matches?competition=premier-league");
    const health=await read("/api/instagram");
    // Synthetic operator capability exists only in this disposable Miniflare.
    const {reviewQueue}=await localService("lib/news/review.server.ts");
    const authority={name:"news-admin",owner:crypto.randomUUID()};
    await database.prepare(`INSERT INTO pipeline_leases(lease_name,owner_token,acquired_at,expires_at)
      VALUES (?,?,'now',strftime('%Y-%m-%dT%H:%M:%fZ','now','+1 minute'))`).bind(authority.name,authority.owner).run();
    const review=await reviewQueue(database,authority);
    await database.prepare("DELETE FROM pipeline_leases WHERE lease_name=?").bind(authority.name).run();
    await assert.rejects(reviewQueue(database,authority),/control_denied/);
    const html=render({quota:dashboard,runs,health,match,review,grant:"disabled"});
    assert.ok(!html.includes(authority.owner));
    assert.match(html,/無執行紀錄的異常<b>1<\/b>/);
    assert.doesNotMatch(html,/owner_token|reservationId|runId|<script|https?:/i);
    await mkdir(".test-results",{recursive:true});
    const folder=await mkdtemp(".test-results/ops-");
    await writeFile(folder+"/dashboard.html",html,{flag:"wx",mode:0o600});
    console.log("Synthetic offline dashboard:",folder+"/dashboard.html");
    const observedAt=new Date(Date.now()+7200000).toISOString();
    const input={observedAt,quotaDay:observedAt.slice(0,10),liveLease:false,drift:records};
    assert.deepEqual(alertRules.evaluateAlertRules(undefined,input).notifications,[]);
    input.observedAt=new Date(Date.now()+8*3600000).toISOString();
    input.quotaDay=input.observedAt.slice(0,10);
    const first=alertRules.evaluateAlertRules(undefined,input);
    assert.equal(first.notifications[0]?.code,"fixture_drift");
    assert.equal(alertRules.evaluateAlertRules(first.state,input).notifications.length,0);
    assert.deepEqual(await drift.detectFixtureDrift({database}),records);
    console.log("drift detected, read-only diagnostics, quota and dedup passed");
  } finally {await harness.close()}
} finally {await app.close()}
