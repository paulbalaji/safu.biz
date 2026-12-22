import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";

const root = resolve("dist");
const origin = "https://safu.pbio.xyz";
const files = await readdir(root, { recursive: true });
assert.deepEqual(
  files.filter((file) => file.endsWith(".html")),
  ["index.html"],
);

const html = await readFile(resolve(root, "index.html"), "utf8");
assert.ok(html.includes("Safu is retired"));
assert.ok(html.includes(`rel="canonical" href="${origin}/"`));
assert.ok(html.includes('href="https://github.com/paulbalaji/safu.biz"'));
assert.ok(html.includes('href="#main"'));
assert.ok(html.includes(`property="og:image" content="${origin}/preview.png"`));
const preview = await readFile(resolve(root, "preview.png"));
assert.deepEqual([preview.readUInt32BE(16), preview.readUInt32BE(20)], [1200, 630]);
assert.doesNotMatch(html, /<script[\s>]/i);

for (const [, href] of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
  const url = new URL(href, origin);
  assert.doesNotMatch(url.hostname, /(^|\.)safu\.biz$/, `Link to retired host: ${href}`);
  if (url.origin !== origin) continue;
  if (url.pathname !== "/")
    assert.ok(files.includes(url.pathname.slice(1)), `Missing asset: ${href}`);
  if (url.hash) assert.ok(html.includes(`id="${url.hash.slice(1)}"`), `Missing anchor: ${href}`);
}

console.log(
  "Verified the retirement page, canonical URL, assets, links, anchors and zero client scripts.",
);
