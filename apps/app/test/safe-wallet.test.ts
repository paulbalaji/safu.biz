import { describe, expect, it } from "vitest";
import { safeWalletUrl } from "../src/safe-wallet.js";

const safe = "0x52908400098527886E0F7030069857D2E4169EE7";
describe("Safe account links", () => {
  it("uses the official network-qualified account URL", () => {
    expect(safeWalletUrl(1, safe)).toBe(`https://app.safe.global/home?safe=eth:${safe}`);
    expect(safeWalletUrl(11155111, safe)).toBe(`https://app.safe.global/home?safe=sep:${safe}`);
    expect(safeWalletUrl(8453, safe)).toBe(`https://app.safe.global/home?safe=base:${safe}`);
  });
  it("normalizes an accepted address without accepting a bad mixed checksum", () => {
    expect(safeWalletUrl(1, safe.toLowerCase())).toBe(
      `https://app.safe.global/home?safe=eth:${safe}`,
    );
    expect(safeWalletUrl(1, "0x52908400098527886e0F7030069857D2E4169EE7")).toBeUndefined();
    expect(safeWalletUrl(1, `${safe}&redirect=https://example.com`)).toBeUndefined();
    expect(safeWalletUrl(1, "javascript:alert(1)")).toBeUndefined();
  });
  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1, 31337])(
    "does not invent a link for invalid or unknown chain %s",
    (chainId) => expect(safeWalletUrl(chainId, safe)).toBeUndefined(),
  );
});
