import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { resolve, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

// Reviewed production transports from the integrity-locked 19.3.1 tarball.
// Revalidate upstream advisories and these fingerprints together on upgrades.
const approved = {
  rsc:["server.edge","0c683fe3b73c44706bf1679b28bdc7067d73748fc3bf85d5202143150243d161"],
  ssr:["client.edge","7138f028ae8ec6b5f5d9efc56e780ff6350b662c54a8e090ec7e9ea5dc784efb"],
  client:["client.browser","00e720dc260f25ac91c429cf3a4c74b6e2692135505eab11e2c8c00a46291123"],
};
const vendor="@vitejs/plugin-rsc/dist/vendor/react-server-dom";
const versions={
  react:"19.3.1","react-dom":"19.3.1","react-server-dom-webpack":"19.3.1",
  [vendor]:"19.3.1","@vitejs/plugin-rsc":"0.5.41",vinext:"1.4.9",next:"16.5.3",vite:"8.4.5",
};
const json=async path=>JSON.parse(await readFile(path,"utf8"));
const digest=async path=>createHash("sha256").update(await readFile(path)).digest("hex");

export async function verifyRsc(source=".", output=resolve(source,"dist"), staged=false) {
  const lock=await json(resolve(source,"package-lock.json"));
  for(const [pkg,version] of Object.entries(versions)){
    const path="node_modules/"+pkg;
    if(pkg!==vendor) assert.equal(lock.packages[path]?.version,version,pkg);
    assert.equal((await json(resolve(path,"package.json"))).version,version,pkg);
  }
  const seen=new Set();
  for(const [env,[role,hash]] of Object.entries(approved)){
    const report=await json(resolve(source,".test-results/modules-"+env+".json"));
    const file="cjs/react-server-dom-webpack-"+role+".production.js";
    assert.equal(report.environment,env);
    assert.deepEqual(report.transports,{["react-server-dom-webpack/"+file]:hash});
    for(const pkg of ["react-server-dom-webpack",vendor]){
      assert.equal(await digest(resolve("node_modules",pkg,file)),hash,pkg+"/"+role);
    }
    assert.ok(!report.modules.includes("next"),"Unexpected Next runtime in "+env);
    const prefix=env==="client"?"dist/client/":"dist/server/";
    assert.ok(Object.keys(report.files).length>0);
    for(const [key,expected] of Object.entries(report.files)){
      assert.ok(key.startsWith(prefix) && !key.includes("..") && !key.includes("\\"));
      const path=resolve(output,key.slice("dist/".length));
      assert.equal(await digest(path),expected,key+" differs from build");
      seen.add(path);
    }
  }
  assert.ok(seen.has(resolve(output,"server/index.js")));
  const generated=/^(?:server\/(?:ssr\/)?(?:__vinext_(?:action_owner_manifest|build_values|cacheability_manifest|cacheability_request_projection|font_owner_manifest|pregenerated_concrete_paths)|__vite_rsc_assets_manifest|vinext-client-assets)|client\/_next\/static\/[\w-]+\/_(?:build|ssg)Manifest)\.js$/;
  for(const dir of ["server","client"]){
    const root=resolve(output,dir);
    for(const file of await readdir(root,{recursive:true})){
      const path=resolve(root,file);
      const key=relative(output,path).split(sep).join("/");
      if(dir==="client") assert.ok(!/\.map$/.test(key),"public source map");
      if(!/\.[mc]?js$/.test(key) || seen.has(path)) continue;
      if(staged && key==="server/stage.js"){
        assert.equal(await digest(path),await digest(resolve(source,"config/mvp/staging-entry.js")));
        continue;
      }
      assert.ok(generated.test(key),"untracked JS "+key);
      assert.doesNotMatch(await readFile(path,"utf8"),/react-server-dom-(?:webpack|parcel|turbopack)|decodeReplyFromAsyncIterable/);
    }
  }
  console.log("RSC 19.3.1 verified: server.edge, client.edge, client.browser;",seen.size,"chunks");
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) await verifyRsc();
