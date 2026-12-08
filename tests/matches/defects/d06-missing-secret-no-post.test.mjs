// Defect D-06 (audit M-11): when provider keys are missing the sidecar still
// builds a payload where every competition is `missing_secret` and POSTs it to
// the ingest endpoint. Four scheduled runs per day therefore keep writing
// failed sync runs and reporting `ok: true`, instead of exiting early.
import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { runSidecar, startHarness } from "../support/harness.mjs";

let harness;

before(async () => {
  harness = await startHarness(["sidecar"]);
});

after(async () => {
  await harness?.close();
});

test("D-06: missing provider keys must not POST an all-failed payload", async () => {
  const { calls, result } = await runSidecar(harness, {
    env: { API_FOOTBALL_KEY: undefined, FOOTBALL_DATA_KEY: undefined },
    overrides: {
      ingest: () => ({ body: { ok: true } }),
    },
  });

  const ingestCalls = calls.filter((call) => call.method === "POST");
  assert.equal(
    ingestCalls.length,
    0,
    "a run without provider credentials must not reach the ingest endpoint",
  );
  assert.equal(result.ok, false, "a run without credentials must not report success");
});
