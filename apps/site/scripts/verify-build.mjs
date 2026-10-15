import assert from "node:assert/strict";
import { access, readdir, readFile } from "node:fs/promises";
import { relative, resolve } from "node:path";

const pages = async (directory) => {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry) => {
      if (entry.isDirectory()) return pages(`${directory}/${entry.name}`);
      return entry.name.endsWith(".html") ? [`${directory}/${entry.name}`] : [];
    }),
  );
  return nested.flat();
};

const counts = await Promise.all(
  [
    ["marketing", "https://safu.biz"],
    ["docs", "https://docs.safu.biz"],
  ].map(async ([target, origin]) => {
    const root = resolve(`.output/${target}`);
    const files = await pages(root);
    assert.ok(files.length > 0, `${target} must contain pages`);
    await Promise.all(
      files.map(async (file) => {
        const html = await readFile(file, "utf8");
        assert.ok(!/<script[\s>]/i.test(html), `${file} must ship no client scripts`);
        assert.ok(html.includes('href="#main"'), `${file} needs a skip link`);
        assert.ok(
          html.includes(`rel="canonical" href="${origin}/`),
          `${file} needs its own canonical origin`,
        );
        const pageUrl = new URL(relative(root, file).replace(/index\.html$/, ""), `${origin}/`);
        await Promise.all(
          [...html.matchAll(/(?:href|src)="([^"#?]+)"/g)].map(async (match) => {
            const path = match[1];
            if (!path) return;
            const url = new URL(path, pageUrl);
            if (url.origin !== origin) return;
            assert.ok(
              !url.pathname.startsWith("/docs/"),
              `${file} contains a development-only route`,
            );
            const targetFile = url.pathname.endsWith("/")
              ? `${url.pathname}index.html`
              : url.pathname;
            await access(resolve(root, `.${targetFile}`));
          }),
        );
      }),
    );
    return files.length;
  }),
);
const count = counts.reduce((total, value) => total + value, 0);
assert.equal(count, 7, "Update expected output routes intentionally when adding pages");
console.log(
  `Verified ${count} HTML pages, canonical origins, local links/assets, and zero client scripts.`,
);
