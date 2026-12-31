import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const resultsDir=path.join(root,'.test-results');
await mkdir(resultsDir,{recursive:true});
const inherited={...process.env};
for(const key of Object.keys(inherited)) if(/API_KEY|_KEY$|TOKEN|SECRET|PASSWORD|CREDENTIAL|META_IG_BUSINESS_ACCOUNT_ID|META_GRAPH|CLOUDFLARE_ACCOUNT_ID|SITES_INTERNAL_BASE_URL/i.test(key)) delete inherited[key];
const env={...inherited,WRANGLER_WRITE_LOGS:'false',WRANGLER_LOG_PATH:'.wrangler/logs',MINIFLARE_REGISTRY_PATH:'.wrangler/registry',CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV:'false',CLOUDFLARE_INCLUDE_PROCESS_ENV:'false'};
const steps=[
  ['site-build',['node_modules/vinext/dist/cli.js','build']],
  ['match-worker-build',['node_modules/vite/bin/vite.js','build','--config','matches-sidecar/vite.config.ts']],
  ['news-worker-test-bundle',['scripts/news-test-bundle.mjs']],
  ['existing-tests',['--test','tests/seo.test.mjs','tests/meta-instagram.test.mjs','tests/news-system.test.mjs','tests/gemini-runtime.test.mjs','tests/news-observation-d1.test.mjs','tests/sidecar.test.mjs','tests/sidecar-cycle.test.mjs','tests/matches.test.mjs','tests/product-enhancements.test.mjs','tests/ops/ag02-staging-deploy.test.mjs','tests/ops/ag03-matches-e2e.test.mjs','tests/ops/ag04-news-pipeline-e2e.test.mjs','tests/ops/ag04-multisource-intel.test.mjs','tests/ops/ag04-multisource-e2e.test.mjs','tests/ops/ag05-admin-ops.test.mjs','tests/ops/gw01-gateway.test.mjs','tests/ops/tf11a-football-data-e2e.test.mjs','tests/ops/tf11b-v11-leagues-ux.test.mjs','tests/ops/v12-ai-news-summarizer.test.mjs','tests/ops/v12-news-media-upgrade.test.mjs']],
  ['v13-roadmap-tests',['--test','tests/ops/v13-wave1-ics-pwa.test.mjs','tests/ops/v13-wave2-news-slots.test.mjs','tests/ops/v13-wave3-broadcast-guides-seo.test.mjs']],
  ['v14-roadmap-tests',['--test','--test-concurrency=2','tests/ops/v14-wave1-release-ops.test.mjs','tests/ops/v14-wave2-d1-editorial-broadcast.test.mjs','tests/ops/v14-wave3-match-detail-personalization-search.test.mjs','tests/ops/v14-wave4-redteam-audit.test.mjs']],
  ['matches-behavior-tests',['--test','tests/matches/behavior/provider-http-errors.test.mjs','tests/matches/behavior/provider-application-errors.test.mjs','tests/matches/behavior/provider-parsing.test.mjs','tests/matches/behavior/sidecar-credentials.test.mjs','tests/matches/behavior/ingest-dedup.test.mjs','tests/matches/behavior/ingest-route.test.mjs','tests/matches/behavior/public-api.test.mjs','tests/matches/behavior/public-error-caching.test.mjs','tests/matches/behavior/competition-timestamp-format.test.mjs','tests/matches/behavior/pipeline.test.mjs','tests/matches/behavior/wcq-partial-end-to-end.test.mjs','tests/matches/behavior/team-identity-shortname.test.mjs','tests/matches/behavior/team-identity-non-latin.test.mjs','tests/matches/behavior/team-identity-edge-cases.test.mjs','tests/matches/behavior/team-identity-ambiguity.test.mjs','tests/matches/behavior/fixture-identity-rounds.test.mjs','tests/matches/behavior/fixture-identity-postponement.test.mjs','tests/matches/behavior/fixture-identity-batch-ambiguity.test.mjs','tests/matches/behavior/fixture-timestamps-monotonic.test.mjs','tests/matches/behavior/per-competition-last-synced.test.mjs','tests/matches/behavior/per-competition-sync-state.test.mjs','tests/matches/behavior/migration-competition-sync-state.test.mjs','tests/matches/behavior/sync-state-page.test.mjs','tests/matches/behavior/multi-season-requests.test.mjs','tests/matches/behavior/quota-ledger.test.mjs','tests/matches/behavior/quota-pipeline.test.mjs','tests/matches/behavior/migration-payload-digest.test.mjs','tests/matches/behavior/payload-digest.test.mjs','tests/matches/behavior/catalog-cache.test.mjs','tests/matches/behavior/drift-detection.test.mjs','tests/matches/behavior/run-diagnostics.test.mjs','tests/matches/behavior/quota-dashboard.test.mjs','tests/matches/behavior/alert-rules.test.mjs']],
  ['offline-ops-tests',['--test','scripts/mvp/ops/test.mjs']],
  ['offline-ops-snapshot',['scripts/mvp/operations.mjs']],
  ['matches-test-tooling',['--test','tests/matches/tools/defect-classifier.test.mjs']],
  ['matches-acceptance-miniflare',['--test','tests/matches/acceptance/miniflare-d1-acceptance.test.mjs']],
  ['production-p0-artifact',['scripts/mvp/production.mjs','build']],
];
const results=[];
for(const [name,args] of steps){
  console.log(`Running ${name}`);
  const result=await new Promise((resolve,reject)=>{
    const started=Date.now();let output='';
    const child=spawn(process.execPath,args,{cwd:root,env,windowsHide:true,stdio:['ignore','pipe','pipe']});
    for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{const text=chunk.toString();output+=text;process.stdout.write(text);});
    child.on('error',reject);child.on('close',code=>resolve({name,code,durationMs:Date.now()-started,output}));
  });
  await writeFile(path.join(resultsDir,`${name}.txt`),result.output);
  results.push({name:result.name,exitCode:result.code,durationMs:result.durationMs});
  if(result.code!==0){process.exitCode=1;break;}
}
await writeFile(path.join(resultsDir,'summary.json'),JSON.stringify({checkedAt:new Date().toISOString(),nodeVersion:process.version,productionCalls:false,steps:results},null,2)+'\n');
console.log(JSON.stringify(results));
