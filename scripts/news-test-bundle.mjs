import { build } from 'vite';
import { fileURLToPath } from 'node:url';
const entry=fileURLToPath(new URL('../sidecar/src/index.ts',import.meta.url));
const outDir=fileURLToPath(new URL('../sidecar/.wrangler/sidecar-compiled/',import.meta.url));
await build({configFile:false,build:{lib:{entry,formats:['es'],fileName:()=> 'index.js'},outDir,emptyOutDir:true,minify:false,target:'es2022'}});
