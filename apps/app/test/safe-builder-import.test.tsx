import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { parseSafeBuilderJson } from "@safu/core/safe-builder";
import { decodeFunctionData, zeroAddress } from "viem";
import { multiSendAbi } from "@safu/core";
import {
  SafeBuilderImporter,
  SafeBuilderProvenance,
} from "../src/components/SafeBuilderImporter.js";
import { decodeSafeBuilderFile, reviewSafeBuilderImport } from "../src/safe-builder-import.js";

const safe = {
  chainId: 1,
  safe: "0x1111111111111111111111111111111111111111" as const,
  nonce: "7",
  owners: ["0x1111111111111111111111111111111111111111" as const],
  threshold: 1,
  version: "1.5.0" as const,
  blockNumber: "123",
};
const action = {
  to: "0x2222222222222222222222222222222222222222",
  value: "9007199254740993",
  data: "0x12345678",
};
function source(count: number) {
  const text = JSON.stringify({
    version: "1.0",
    chainId: "1",
    createdAt: 0,
    meta: { name: "Untrusted", createdFromSafeAddress: safe.safe },
    transactions: Array.from({ length: count }, () => action),
  });
  return {
    text,
    fileName: "builder.json",
    imported: parseSafeBuilderJson(text, { chainId: safe.chainId, safe: safe.safe }),
  };
}

describe("Safe Builder ordinary review boundary", () => {
  it("preserves source UTF-8 and refuses invalid bytes instead of replacing ABI text", () => {
    const text = source(1).text;
    expect(decodeSafeBuilderFile(new TextEncoder().encode(text).buffer)).toBe(text);
    expect(() => decodeSafeBuilderFile(Uint8Array.from([0xc3, 0x28]).buffer)).toThrow("UTF-8");
    expect(() => decodeSafeBuilderFile(new ArrayBuffer(128 * 1024 + 1))).toThrow("128 KiB");
  });
  it("prepares exactly one direct CALL at the fresh selected nonce without a batch helper", () => {
    const imported = source(1),
      result = reviewSafeBuilderImport(imported, safe);
    expect(result.proposal.transaction).toEqual({
      ...action,
      operation: 0,
      nonce: "7",
      safeTxGas: "0",
      baseGas: "0",
      gasPrice: "0",
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
    });
    expect(result.actions).toHaveLength(1);
    expect(result.total).toBe(action.value);
    expect(imported.text).toContain('"name":"Untrusted"');
    expect(
      reviewSafeBuilderImport(imported, { ...safe, nonce: "8" }).proposal.transaction.nonce,
    ).toBe("8");
    expect(() => reviewSafeBuilderImport(imported, { ...safe, chainId: 2 })).toThrow(
      "selected Safe",
    );
    expect(() =>
      reviewSafeBuilderImport(imported, {
        ...safe,
        safe: "0x3333333333333333333333333333333333333333",
      }),
    ).toThrow("selected Safe");
    const html = renderToStaticMarkup(<SafeBuilderProvenance source={result.source} />);
    expect(html).toContain("Untrusted source: Untrusted");
    expect(html).toContain("builder.json");
    expect(html).toContain("Safe authority");
    expect(html).toContain('data-testid="safe-builder-original"');
  });
  it("retains the canonical CALL-only ordered MultiSend for two calls", () => {
    const result = reviewSafeBuilderImport(source(2), safe);
    expect(result.proposal.transaction.operation).toBe(1);
    expect(result.actions).toHaveLength(2);
    expect(result.total).toBe((BigInt(action.value) * 2n).toString());
    const decoded = decodeFunctionData({
      abi: multiSendAbi,
      data: result.proposal.transaction.data,
    });
    expect(decoded.functionName).toBe("multiSend");
  });
  it.each([false, true])(
    "keeps native import controls mounted with initial open=%s and no SSR side effects",
    (initiallyOpen) => {
      const unexpected = vi.fn(() => {
        throw new Error("Unexpected import or network");
      });
      const network = vi.spyOn(globalThis, "fetch").mockImplementation(unexpected);
      try {
        const html = renderToStaticMarkup(
          <SafeBuilderImporter
            initiallyOpen={initiallyOpen}
            safe={safe}
            revision={0}
            disabled={false}
            onImport={unexpected}
          />,
        );
        expect(html).toContain('type="file"');
        expect(html).toContain('accept=".json,application/json"');
        expect(html).toContain("Choose or drop");
        expect(html).toContain("Paste JSON instead");
        expect(html).toContain('data-testid="safe-builder-json"');
        expect(html).toContain("Import JSON");
        const tools = html.match(/<details[^>]*data-testid="safe-builder-import-tools"[^>]*>/)?.[0];
        expect(tools).toBeDefined();
        expect(tools?.includes('open=""')).toBe(initiallyOpen);
        expect(html).toContain("Import Safe Builder JSON");
        expect(html).toContain("A file with one call opens directly in Review.");
        expect(unexpected).not.toHaveBeenCalled();
      } finally {
        network.mockRestore();
      }
    },
  );
});
