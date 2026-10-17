import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/index.js";

const revalidate = "public, max-age=0, must-revalidate";
const immutable = "public, max-age=31536000, immutable";

function assetResponse(contentType: string, status = 200) {
  return new Response(status === 304 ? null : "asset bytes", {
    status,
    headers: {
      "Content-Type": contentType,
      "Cache-Control": revalidate,
      ETag: '"build-one"',
      "Content-Encoding": "br",
      Vary: "Accept-Encoding",
    },
  });
}

describe("app asset caching", () => {
  it.each(
    [
      { path: "/assets/index-By1pt1MS.js", type: "text/javascript; charset=utf-8" },
      { path: "/assets/runtime-Cr_4-1Z9.js", type: "application/javascript" },
      { path: "/assets/index-A01bcD_-.css", type: "text/css" },
    ].flatMap((asset) => ["GET", "HEAD"].map((method) => ({ ...asset, method }))),
  )("reuses $method $path without browser revalidation", async ({ path, type, method }) => {
    const fetch = vi.fn(async () => assetResponse(type));
    const response = await createApp().request(path, { method }, { ASSETS: { fetch } });
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe(immutable);
    expect(response.headers.get("ETag")).toBe('"build-one"');
    expect(response.headers.get("Content-Encoding")).toBe("br");
    expect(response.headers.get("Vary")).toBe("Accept-Encoding");
    expect(response.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(fetch).toHaveBeenCalledOnce();
    expect(await response.text()).toBe(method === "HEAD" ? "" : "asset bytes");
  });

  it.each([
    ["/", "text/html", 200],
    ["/safes/1/0x1111111111111111111111111111111111111111", "text/html", 200],
    ["/assets/missing-By1pt1MS.js", "text/html", 200],
    ["/assets/index-By1pt1MS.js", "text/javascript", 404],
    ["/assets/index-By1pt1MS.js", "text/javascript", 304],
    ["/assets/index-By1pt1MS.js", "text/javascript", 206],
    ["/assets/index-By1pt1MS.js", "text/css", 200],
    ["/assets/index-By1pt1MS.css", "text/javascript", 200],
    ["/assets/index.js", "text/javascript", 200],
    ["/wallets/rabby.svg", "image/svg+xml", 200],
    ["/elsewhere/index-By1pt1MS.js", "text/javascript", 200],
  ])("preserves revalidation for %s (%s, %s)", async (path, type, status) => {
    const response = await createApp().request(
      path,
      {},
      {
        ASSETS: { fetch: async () => assetResponse(type, status) },
      },
    );
    expect(response.status).toBe(status);
    expect(response.headers.get("Cache-Control")).toBe(revalidate);
  });

  it("keeps API misses private and refuses writes without fetching an asset", async () => {
    const fetch = vi.fn(async () => assetResponse("text/javascript"));
    const app = createApp();
    const api = await app.request("/api/assets/index-By1pt1MS.js", {}, { ASSETS: { fetch } });
    expect(api.status).toBe(404);
    expect(api.headers.get("Cache-Control")).toBe("no-store");
    const write = await app.request(
      "/assets/index-By1pt1MS.js",
      { method: "POST" },
      { ASSETS: { fetch } },
    );
    expect(write.status).toBe(405);
    expect(fetch).not.toHaveBeenCalled();
  });
});
