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
      expect([...markup.matchAll(/<([a-zA-Z]+)/gu)].map((match) => match[1])).toEqual([
        "svg",
        ...Array.from({ length: 9 }, () => ["g", "path"]).flat(),
      ]);
      expect([...markup.matchAll(/ fill="([^"]+)"/gu)].map((match) => match[1])).toEqual(
        Array.from({ length: 9 }, () => "currentColor"),
      );
      const opacity = [...markup.matchAll(/ fill-opacity="([^"]+)"/gu)];
      expect(opacity).toHaveLength(9);
      for (const value of opacity) {
        expect([0.26, 0.5, 0.8]).toContain(Number(value[1]));
        expect(Number(value[1])).toBeGreaterThan(0);
        expect(Number(value[1])).toBeLessThan(1);
      }
      expect(markup.match(/^<svg\b[^>]*>/u)?.[0]).not.toMatch(/\bopacity=/u);
      expect(markup).not.toMatch(/#[0-9a-f]{3,8}\b/iu);
      const placements = [...markup.matchAll(/translate\((\d+) (\d+)\) rotate\((\d+) 6 6\)/gu)];
      expect(placements).toHaveLength(9);
      for (const placement of placements) {
        expect(Number(placement[1])).toBeGreaterThanOrEqual(6);
        expect(Number(placement[1]) + 12).toBeLessThanOrEqual(42);
        expect(Number(placement[2])).toBeGreaterThanOrEqual(6);
        expect(Number(placement[2]) + 12).toBeLessThanOrEqual(42);
        expect([0, 90, 180, 270]).toContain(Number(placement[3]));
      }
      for (const path of markup.matchAll(/ d="([^"]+)"/gu))
        for (const coordinate of path[1]?.match(/\d+/gu) ?? []) {
          expect(Number(coordinate)).toBeGreaterThanOrEqual(0);
          expect(Number(coordinate)).toBeLessThanOrEqual(12);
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
});
