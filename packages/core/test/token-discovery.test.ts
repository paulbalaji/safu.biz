import { describe, expect, it, vi } from "vitest";
import { getAddress, zeroAddress } from "viem";
import {
  tokenDiscoveryQuerySchema,
  tokenDiscoveryResponseSchema,
  tokenDiscoverySymbolSchema,
} from "../src/token-discovery.js";

const safe = "0x1111111111111111111111111111111111111111";
const token = "0x52908400098527886e0f7030069857d2e4169ee7";
const page = () => ({
  chainId: 1,
  safe,
  source: "alchemy-token-api",
  retrievedAt: "2026-10-15T00:00:00Z",
  candidates: [{ token, symbol: " TKN " }],
  nextPageKey: "opaque/cursor?x=1",
  examined: 1,
  skipped: { zeroBalance: 0, failedBalance: 0, invalidEntry: 0, duplicate: 0 },
  labelsIncomplete: false,
});
describe("token suggestion schemas", () => {
  it("clones and normalizes the exact suggestion DTO without indexed amounts or authority", () => {
    const input = page();
    const parsed = tokenDiscoveryResponseSchema.parse(input);
    expect(parsed.candidates).toEqual([{ token: getAddress(token), symbol: "TKN" }]);
    parsed.candidates[0] = { token: safe, symbol: null };
    expect(input.candidates).toEqual([{ token, symbol: " TKN " }]);
    expect(
      tokenDiscoveryQuerySchema.parse({ chainId: 1, safe, pageKey: "opaque/cursor?x=1" }),
    ).toEqual({ chainId: 1, safe, pageKey: "opaque/cursor?x=1" });
    for (const field of ["balance", "decimals", "logo", "name", "price", "verified"])
      expect(() =>
        tokenDiscoveryResponseSchema.parse({ ...page(), [field]: "untrusted" }),
      ).toThrow();
    expect(() =>
      tokenDiscoveryResponseSchema.parse({
        ...page(),
        candidates: [{ token, symbol: "TKN", balance: "1" }],
      }),
    ).toThrow();
  });
  it("checks every finite examined/candidate/skipped partition with independent accounting", () => {
    for (let examined = 0; examined <= 8; examined += 1) {
      for (let candidates = 0; candidates <= examined; candidates += 1) {
        const input = {
          ...page(),
          examined,
          candidates: Array.from({ length: candidates }, (_, n) => ({
            token: `0x${(n + 1).toString(16).padStart(40, "0")}`,
            symbol: null,
          })),
          skipped: {
            zeroBalance: examined - candidates,
            failedBalance: 0,
            invalidEntry: 0,
            duplicate: 0,
          },
        };
        expect(tokenDiscoveryResponseSchema.parse(input).examined).toBe(examined);
        expect(() =>
          tokenDiscoveryResponseSchema.parse({ ...input, examined: examined + 1 }),
        ).toThrow();
      }
    }
  });
  it.each([zeroAddress, "0x52908400098527886e0F7030069857D2E4169EE7", "0x1234"])(
    "rejects noncanonical/zero address %s",
    (address) => {
      expect(() => tokenDiscoveryQuerySchema.parse({ chainId: 1, safe: address })).toThrow();
      expect(() =>
        tokenDiscoveryResponseSchema.parse({
          ...page(),
          candidates: [{ token: address, symbol: null }],
        }),
      ).toThrow();
    },
  );
  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, "1", null])(
    "rejects invalid chain ID %s",
    (chainId) => {
      expect(() => tokenDiscoveryQuerySchema.parse({ chainId, safe })).toThrow();
      expect(() => tokenDiscoveryResponseSchema.parse({ ...page(), chainId })).toThrow();
    },
  );
  it.each([
    "\u0000",
    "\u001b",
    "\u007f",
    "\u0085",
    "\u202e",
    "\u{e0001}",
    "\ud800",
    "\u2028",
    "\u2029",
  ])("refuses control/format/surrogate text %s", (bad) => {
    expect(() => tokenDiscoverySymbolSchema.parse(`T${bad}KN`)).toThrow();
    expect(() =>
      tokenDiscoveryQuerySchema.parse({ chainId: 1, safe, pageKey: `a${bad}b` }),
    ).toThrow();
    expect(() =>
      tokenDiscoveryResponseSchema.parse({ ...page(), nextPageKey: `a${bad}b` }),
    ).toThrow();
  });
  it("bounds UTF-8 rather than JavaScript length and preserves cursor bytes without trimming", () => {
    expect(tokenDiscoverySymbolSchema.parse("é".repeat(32))).toBe("é".repeat(32));
    expect(tokenDiscoverySymbolSchema.parse("😀".repeat(16))).toBe("😀".repeat(16));
    for (const value of ["é".repeat(33), "😀".repeat(17), "x".repeat(65), "", "   "])
      expect(() => tokenDiscoverySymbolSchema.parse(value)).toThrow();
    for (const pageKey of ["x".repeat(512), "😀".repeat(128), " cursor "])
      expect(tokenDiscoveryQuerySchema.parse({ chainId: 1, safe, pageKey }).pageKey).toBe(pageKey);
    for (const pageKey of ["x".repeat(513), "😀".repeat(129), ""])
      expect(() => tokenDiscoveryQuerySchema.parse({ chainId: 1, safe, pageKey })).toThrow();
  });
  it("refuses bad counters, duplicate addresses, dates and source claims", () => {
    const input = page();
    for (const examined of [-1, 9, 1.5, "1"])
      expect(() => tokenDiscoveryResponseSchema.parse({ ...input, examined })).toThrow();
    expect(() =>
      tokenDiscoveryResponseSchema.parse({
        ...input,
        candidates: [input.candidates[0], input.candidates[0]],
        examined: 2,
      }),
    ).toThrow();
    expect(() =>
      tokenDiscoveryResponseSchema.parse({ ...input, skipped: { ...input.skipped, duplicate: 1 } }),
    ).toThrow();
    for (const retrievedAt of ["yesterday", "2026-99-15T00:00:00Z", "x".repeat(100_000)])
      expect(() => tokenDiscoveryResponseSchema.parse({ ...input, retrievedAt })).toThrow();
    expect(() =>
      tokenDiscoveryResponseSchema.parse({ ...input, source: "current-owner-state" }),
    ).toThrow();
    expect(() =>
      tokenDiscoveryQuerySchema.parse({ chainId: 1, safe, rpcUrl: "https://untrusted.invalid" }),
    ).toThrow();
  });
  it("rejects oversized shallow candidate arrays before visiting their entries", () => {
    const candidates = Array.from({ length: 9 }, () => ({ token, symbol: null }));
    const visit = vi.fn(() => {
      throw new Error("must not visit");
    });
    Object.defineProperty(candidates, 0, { get: visit });
    expect(() => tokenDiscoveryResponseSchema.parse({ ...page(), candidates })).toThrow();
    expect(visit).not.toHaveBeenCalled();
    expect(() =>
      tokenDiscoveryResponseSchema.parse({
        ...page(),
        candidates: [{ token, symbol: "x".repeat(1_000_000) }],
      }),
    ).toThrow();
    const cyclic: Record<string, unknown> = { token };
    cyclic.symbol = cyclic;
    expect(() => tokenDiscoveryResponseSchema.parse({ ...page(), candidates: [cyclic] })).toThrow();
  });
});
