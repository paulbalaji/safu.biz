import { defineConfig } from "astro/config";

export default defineConfig({
  site: "https://safu.pbio.xyz",
  output: "static",
  trailingSlash: "always",
  build: { inlineStylesheets: "never" },
});
