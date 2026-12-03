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

const root = resolve("dist");
const origin = "https://safu.biz";
const files = await pages(root);
const routes = files
  .map((file) => `/${relative(root, file).replace(/index\.html$/, "")}`)
  .toSorted();
assert.deepEqual(routes, ["/", "/architecture/", "/roadmap/", "/security/"]);
await Promise.all(
  files.map(async (file) => {
    const html = await readFile(file, "utf8");
    const path = `/${relative(root, file).replace(/index\.html$/, "")}`;
    assert.ok(!/<script[\s>]/i.test(html), `${file} must ship no client scripts`);
    assert.ok(html.includes('href="#main"'), `${file} needs a skip link`);
    assert.ok(
      html.includes(`rel="canonical" href="${origin}${path}"`),
      `${file} needs its own canonical URL`,
    );
    assert.ok(!html.includes("docs.safu.biz"), `${file} links to the retired docs host`);
    assert.ok(!html.includes("app.safu.biz"), `${file} links to the retired app host`);
    if (path === "/") {
      assert.ok(html.includes('href="https://github.com/paulbalaji/safu.biz"'));
    }
    const pageUrl = new URL(path, origin);
    await Promise.all(
      [...html.matchAll(/(?:href|src)="([^"?]+)"/g)].map(async (match) => {
        const url = new URL(match[1], pageUrl);
        if (url.origin !== origin) return;
        const targetFile = url.pathname.endsWith("/") ? `${url.pathname}index.html` : url.pathname;
        const target = resolve(root, `.${targetFile}`);
        await access(target);
        if (url.hash) {
          const targetHtml = await readFile(target, "utf8");
          assert.ok(
            targetHtml.includes(`id="${url.hash.slice(1)}"`),
            `${file} has a missing anchor ${url.href}`,
          );
        }
      }),
    );
  }),
);
console.log(
  `Verified ${files.length} HTML pages, canonical URLs, local links/assets/anchors, and zero client scripts.`,
);
