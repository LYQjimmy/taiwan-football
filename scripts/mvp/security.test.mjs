import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { cp, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { verifyRsc } from "./check-rsc.mjs";

const require = createRequire(import.meta.url);

test("Drizzle loader and Satori resolve the reviewed patches and retain their APIs", async()=>{
  const kit=createRequire(require.resolve("@esbuild-kit/core-utils"));
  assert.equal(kit("esbuild").version,"0.25.12");
  const { transformSync, transform } = require("@esbuild-kit/core-utils");
  for(const fn of [transformSync,transform]){
    const {code} = await fn("const checked: boolean = true;",resolve("offline-test.ts"));
    assert.match(code,/checked/);
    assert.doesNotMatch(code,/: boolean/);
  }
  const og=createRequire(require.resolve("@vercel/og"));
  const satori=createRequire(og.resolve("satori"));
  const zip=satori("fflate");
  const bytes=new Uint8Array([1,2,3]);
  assert.deepEqual(zip.unzipSync(zip.zipSync({"test.txt":bytes}))["test.txt"],bytes);
});

test("RSC gate rejects old decoder provenance and edited Worker chunks",async()=>{
  const source=await mkdtemp(resolve(".test-results","rsc-negative-"));
  await cp("package-lock.json",resolve(source,"package-lock.json"));
  const file=resolve(source,".test-results/modules-rsc.json");
  await cp(".test-results/modules-rsc.json",file);
  const report=JSON.parse(await readFile(file,"utf8"));
  const previous=structuredClone(report);
  previous.transports[Object.keys(report.transports)[0]]=
    "0d305b21121887becb69f0871795916ae9700b3372f7b576f0e15497e8e18217";
  await writeFile(file,JSON.stringify(previous));
  await assert.rejects(verifyRsc(source,resolve("dist")),{code:"ERR_ASSERTION"});
  report.files["dist/server/index.js"]="0".repeat(64);
  await writeFile(file,JSON.stringify(report));
  await assert.rejects(verifyRsc(source,resolve("dist")),/differs from build/);
});
