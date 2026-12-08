import preact from "@preact/preset-vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [preact()],
  root: ".",
  build: {
    manifest: true,
    outDir: "__trae_deploy_assets__",
    emptyOutDir: true,
    rollupOptions: {
      input: "src/client/main.tsx",
    },
  },
});
