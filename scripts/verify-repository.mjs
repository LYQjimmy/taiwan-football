import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const git=(...args)=>execFileSync('git',['-c',`safe.directory=${root.replaceAll('\\','/')}`,'-C',root,...args],{windowsHide:true,maxBuffer:32*1024*1024});
const rules=[
  ['google-key',/AIza[0-9A-Za-z_-]{30,}/],
  ['github-token',/(?:gh[pousr]_[0-9A-Za-z]{25,}|github_pat_[0-9A-Za-z_]{30,})/],
  ['openai-key',/sk-(?:proj-)?[0-9A-Za-z_-]{35,}/],
  ['private-key',/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/],
  ['jwt',/eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/],
  ['literal-provider-key',/(?:API_FOOTBALL_KEY|FOOTBALL_DATA_KEY|MATCHES_SIDECAR_TOKEN|GEMINI_API_KEY|META_PAGE_ACCESS_TOKEN)\s*[:=]\s*["'][A-Za-z0-9_./+=-]{24,}["']/],
  ['credential-in-url',/https?:\/\/[^\s/:"']+:[^\s/@"']+@/],
];
const findings=[];
function inspect(name,bytes,label){
  if(!name.endsWith('.env.example') && /(^|\/)(node_modules|\.wrangler|dist|\.next|\.vinext|\.git|\.test-results)(\/|$)|(^|\/)\.env($|\.)|(^|\/)\.dev\.vars|\.(pem|key|p12|pfx|log|sqlite|sqlite3|db|zip|tar|tgz|bak)$/.test(name)) findings.push({path:name,ref:label,rule:'forbidden-path'});
  if(/\.(tsx?|jsx?|mjs|jsonc?|md|sql|css|ya?ml)$/.test(name)||name.endsWith('.env.example')){
    const text=bytes.toString('utf8');
    for(const [rule,pattern]of rules)if(pattern.test(text)) findings.push({path:name,ref:label,rule});
    if(name.endsWith('.env.example'))for(const line of text.split(/\r?\n/))if(/^\s*[A-Za-z_][A-Za-z0-9_]*\s*=\s*\S/.test(line))findings.push({path:name,ref:label,rule:'nonempty-env-example'});
  }
}
const paths=[...new Set(git('ls-files','--cached','--others','--exclude-standard','-z').toString().split('\0').filter(Boolean))];
for(const name of paths)inspect(name,await readFile(path.join(root,name)),'working-tree');
const commits=git('rev-list','--all').toString().trim().split('\n').filter(Boolean);
let historyFileChecks=0;
for(const commit of commits){
  const names=git('ls-tree','-r','-z','--name-only',commit).toString().split('\0').filter(Boolean);
  for(const name of names){inspect(name,git('show',`${commit}:${name}`),commit);historyFileChecks++;}
}
const hosting=JSON.parse(await readFile(path.join(root,'.openai/hosting.json'),'utf8'));
if(hosting.project_id!=='appgprj_6a6f6a5490f88191abb938d1f53c3c35'||hosting.d1!=='DB'||hosting.r2!==null)findings.push({path:'.openai/hosting.json',rule:'unexpected-site-identity'});
if(findings.length){console.error(JSON.stringify({findings,valuesSuppressed:true},null,2));process.exitCode=1;}
else console.log(JSON.stringify({workingFilesChecked:paths.length,commitsChecked:commits.length,historyFileChecks,findings:0,envExamplesEmpty:true,siteIdentityPreserved:true,limitation:'Pattern scan is not an exhaustive proof of all possible credentials.'}));
