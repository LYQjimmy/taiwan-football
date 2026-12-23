import assert from "node:assert/strict";
import {startHarness} from "../../tests/matches/support/harness.mjs";
import {site,migrate,seedMatches} from "./local.mjs";

const app=await site({});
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
