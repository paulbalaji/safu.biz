import { defineConfig } from "astro/config";

export default defineConfig({
  site: "https://safu.biz",
  output: "static",
  trailingSlash: "always",
  build: { inlineStylesheets: "never" },
});
