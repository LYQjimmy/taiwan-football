import { createHash } from "node:crypto";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve, relative } from "node:path";
import type { Plugin } from "vite";

// Only emitted chunks count. Save module provenance outside both deploy trees.
// A bare package version misses @vitejs/plugin-rsc's vendored transport.
export function rscAudit(): Plugin {
  return {
    name: "sites-rsc-audit",
    apply: "build",
    enforce: "post",
    writeBundle(options, bundle) {
      const environment = this.environment.name;
      const modules = new Set<string>();
      const transports: Record<string,string> = {};
      const files: Record<string,string> = {};
      const hash = (input: Buffer | string) => createHash("sha256").update(input).digest("hex");
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== "chunk") continue;
        const path = resolve(options.dir!, chunk.fileName);
        files[relative(process.cwd(),path).replaceAll("\\","/")] = hash(chunk.code);
        for (const id of Object.keys(chunk.modules)) {
          const normalized = id.replaceAll("\\","/");
          const name = normalized.split("/node_modules/").at(-1);
          if (!name || !normalized.includes("/node_modules/")) continue;
          modules.add(name.split("/").slice(0,name.startsWith("@") ? 2 : 1).join("/"));
          if (/react-server-dom-(webpack|parcel|turbopack).*\.js$/.test(name) && name.includes("/cjs/")) {
            transports[name] = hash(readFileSync(id));
          }
        }
      }
      mkdirSync(".test-results",{recursive:true});
      writeFileSync(`.test-results/modules-${environment}.json`,
        JSON.stringify({environment,modules:[...modules].sort(),transports,files},null,2)+"\n");
    },
  };
}
