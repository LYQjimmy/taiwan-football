import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

export default defineConfig({
  build: {
    emptyOutDir: true,
    lib: {
      entry: fileURLToPath(new URL("./src/index.ts", import.meta.url)),
      formats: ["es"],
      fileName: () => "index.js",
    },
    minify: false,
    outDir: fileURLToPath(new URL("./dist", import.meta.url)),
    rollupOptions: {
      output: { entryFileNames: "index.js" },
    },
    target: "es2022",
  },
});

