import { cp, mkdir, readdir, rm } from "node:fs/promises";

await rm(".output", { recursive: true, force: true });
await mkdir(".output/marketing", { recursive: true });
await cp("dist/docs", ".output/docs", { recursive: true });
const entries = (await readdir("dist")).filter((entry) => entry !== "docs");
await Promise.all(
  entries.map(async (entry) => {
    await cp(`dist/${entry}`, `.output/marketing/${entry}`, { recursive: true });
    if (entry === "_astro" || entry === "favicon.svg" || entry === "_headers") {
      await cp(`dist/${entry}`, `.output/docs/${entry}`, { recursive: true });
    }
  }),
);
console.log("Prepared independent static marketing and documentation outputs.");
