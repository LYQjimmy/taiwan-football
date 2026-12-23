import { registerHooks } from "node:module";

// Vinext 1.x statically imports optional Workers tracing. Only resolve that
// entry chunk during Node tests. Do not supply env or intercept the dynamic
// bindings used by DB/auth. Workerd always loads the real platform module.
export async function importWorker(url) {
  const root = new URL("../dist/server/_next/static/", import.meta.url).href;
  const hook = registerHooks({
    resolve(id, context, next) {
      if (id === "cloudflare:workers" && context.parentURL?.startsWith(root+"worker-entry-")) {
        return {url:"data:text/javascript,export%20%7B%7D", shortCircuit:true};
      }
      return next(id, context);
    },
  });
  try { return await import(url); } finally { hook.deregister(); }
}
