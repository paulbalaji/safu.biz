import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { getAddress } from "viem";
import { AccountIcon } from "../src/components/AccountIcon.js";

const safe = "0xabcdef1234567890abcdef1234567890abcdef12";
const render = (chainId = 1, address = safe) =>
  renderToStaticMarkup(<AccountIcon chainId={chainId} safe={getAddress(address)} />);

afterEach(() => vi.unstubAllGlobals());

describe("account identity artwork", () => {
  it("stays stable across address casing, account labels and repeated renders", () => {
    const original = { chainId: 1, safe, name: "Treasury" } as const;
    const renamed = { ...original, name: "Operations", safe: getAddress(safe) };
    const first = renderToStaticMarkup(<AccountIcon {...original} />);
    expect(renderToStaticMarkup(<AccountIcon {...renamed} />)).toBe(first);
    expect(render()).toBe(first);
    expect(render()).toBe(first);
    expect(first).not.toContain("Treasury");
    expect(first).not.toContain(safe);
  });

  it("distinguishes representative account and chain identities without claiming uniqueness", () => {
    const icons = [
      render(1),
      render(10),
      render(137),
      render(42161),
      render(1, "0x0000000000000000000000000000000000000001"),
      render(1, "0x0000000000000000000000000000000000000002"),
      render(1, "0xffffffffffffffffffffffffffffffffffffffff"),
    ];
    expect(new Set(icons).size).toBe(icons.length);
  });

  it("renders bounded decorative vector geometry without shared IDs or resources", () => {
    for (const chainId of [1, 10, 137, 42161]) {
      const markup = renderToStaticMarkup(
        <AccountIcon chainId={chainId} safe={safe} className="account-icon" />,
      );
      expect(markup).toContain('class="account-icon"');
      expect(markup).toContain('viewBox="0 0 48 48"');
      expect(markup).toContain('aria-hidden="true"');
      expect(markup).toContain('focusable="false"');
      expect(markup.length).toBeLessThan(2_500);
      const tags = [...markup.matchAll(/<([a-zA-Z]+)/gu)].map((match) => match[1]);
      expect(tags[0]).toBe("svg");
      expect(tags.every((tag) => ["svg", "g", "path"].includes(tag ?? ""))).toBe(true);
      const paths = [...markup.matchAll(/ d="([^"]+)"/gu)];
      expect(paths.length).toBeGreaterThan(0);
      expect(paths.length).toBeLessThanOrEqual(12);
      expect([...markup.matchAll(/ fill="([^"]+)"/gu)].map((match) => match[1])).toEqual([
        "currentColor",
      ]);
      const opacity = [...markup.matchAll(/ fill-opacity="([^"]+)"/gu)];
      expect(opacity.length).toBeGreaterThan(0);
      expect(opacity.length).toBeLessThanOrEqual(12);
      for (const value of opacity) {
        expect(Number(value[1])).toBeGreaterThan(0);
        expect(Number(value[1])).toBeLessThan(1);
      }
      expect(markup.match(/^<svg\b[^>]*>/u)?.[0]).not.toMatch(/\bopacity=/u);
      expect(markup).not.toMatch(/#[0-9a-f]{3,8}\b/iu);
      for (const path of paths)
        for (const coordinate of path[1]?.match(/\d+/gu) ?? []) {
          expect(Number(coordinate)).toBeGreaterThanOrEqual(0);
          expect(Number(coordinate)).toBeLessThanOrEqual(48);
        }
      expect(markup).not.toMatch(
        /\b(?:id|href|src|style|on\w+)=|url\(|NaN|Infinity|<title|<text|<image|<foreignObject|<script|<animate/iu,
      );
      expect(
        renderToStaticMarkup(
          <>
            <AccountIcon chainId={chainId} safe={safe} />
            <AccountIcon chainId={chainId} safe={safe} />
          </>,
        ),
      ).toBe(render(chainId) + render(chainId));
    }
  });

  it("needs no browser, storage, network, clock or random source during SSR", () => {
    const unexpected = () => {
      throw new Error("Unexpected account-icon side effect");
    };
    vi.stubGlobal("fetch", unexpected);
    vi.stubGlobal("localStorage", { getItem: unexpected, setItem: unexpected });
    vi.stubGlobal("sessionStorage", { getItem: unexpected, setItem: unexpected });
    const random = vi.spyOn(Math, "random").mockImplementation(unexpected);
    const now = vi.spyOn(Date, "now").mockImplementation(unexpected);
    try {
      expect(render()).toContain("<svg");
    } finally {
      random.mockRestore();
      now.mockRestore();
    }
  });

  it("varies whole-cell silhouettes across a bounded public synthetic sample with separated visible anchors", () => {
    const layouts = new Set<string>();
    let changedChainLayouts = 0;
    const positions = (markup: string) => {
      const cells = [
        ...markup.matchAll(
          /<g transform="translate\(([\d.]+) ([\d.]+)\) scale\(([\d.]+)\) rotate\((0|90|180|270) 6 6\)" fill-opacity="([\d.]+)">/gu,
        ),
      ].map((match) => ({
        x: Number(match[1]),
        y: Number(match[2]),
        scale: Number(match[3]),
        opacity: Number(match[5]),
      }));
      expect(cells.length).toBeGreaterThanOrEqual(2);
      expect(cells.length).toBeLessThanOrEqual(3);
      expect(new Set(cells.map((cell) => cell.x)).size).toBe(2);
      expect(new Set(cells.map((cell) => cell.y)).size).toBe(2);
      expect(cells.some((cell) => cell.opacity === 0.8)).toBe(true);
      expect(cells.filter((cell) => cell.opacity >= 0.5).length).toBeGreaterThanOrEqual(2);
      for (const cell of cells) {
        expect([6, 26]).toContain(cell.x);
        expect([6, 26]).toContain(cell.y);
        expect(cell.scale * 12).toBe(16);
        expect([0.26, 0.5, 0.8]).toContain(cell.opacity);
        expect(cell.x + 12 * cell.scale).toBeLessThanOrEqual(42);
        expect(cell.y + 12 * cell.scale).toBeLessThanOrEqual(42);
      }
      for (const first of cells)
        for (const second of cells) {
          if (first === second) continue;
          if (first.y === second.y)
            expect(Math.abs(first.x - second.x) - first.scale * 12).toBeGreaterThanOrEqual(4);
          if (first.x === second.x)
            expect(Math.abs(first.y - second.y) - first.scale * 12).toBeGreaterThanOrEqual(4);
        }
      const layout = cells
        .map((cell) => `${cell.x},${cell.y}`)
        .sort()
        .join("|");
      expect(new Set(cells.map((cell) => `${cell.x},${cell.y}`)).size).toBe(cells.length);
      layouts.add(layout);
      return layout;
    };
    for (let index = 1; index <= 256; index++) {
      const address = getAddress(`0x${BigInt(index).toString(16).padStart(40, "0")}`);
      const first = positions(render(1, address));
      const second = positions(render(10, address));
      if (first !== second) changedChainLayouts++;
    }
    // Finite sample evidence: two diagonal pairs and four three-cell footprints.
    // This asserts visible macro variation, not universal account uniqueness.
    expect(layouts.size).toBe(6);
    expect(changedChainLayouts).toBeGreaterThan(128);
  });
});
