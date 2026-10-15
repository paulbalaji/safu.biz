import { describe, expect, it } from "vitest";
import {
  BaseError,
  ContractFunctionRevertedError,
  ExecutionRevertedError,
  HttpRequestError,
  InsufficientFundsError,
  NonceTooHighError,
  NonceTooLowError,
  TimeoutError,
  TransactionReceiptNotFoundError,
  WaitForTransactionReceiptTimeoutError,
} from "viem";
import { SafeReadError } from "@safu/core";
import { publicErrorMessage, submittedTransactionHash } from "../src/errors.js";

const reflected = "https://rpc.example/private-value\u001b[2J";
const hash = `0x${"aa".repeat(32)}` as const;
const provider = new BaseError(reflected, { details: reflected, metaMessages: [reflected] });

describe("public CLI errors", () => {
  it.each([new SyntaxError(reflected), new TypeError(reflected), new RangeError(reflected)])(
    "sanitizes native parsing exceptions as well as provider error wrappers",
    (error) => {
      expect(publicErrorMessage(error)).toBe(
        "Data could not be interpreted. Check input files and RPC configuration. Inspect any accepted transaction before retrying.",
      );
    },
  );
  it.each([undefined, null, {}, reflected, "0x11", `0x${"z".repeat(64)}`])(
    "refuses malformed submission results without reflecting them",
    (input) => {
      expect(() => submittedTransactionHash(input)).toThrow(
        "Submission may have occurred; inspect the payer account before retrying.",
      );
    },
  );
  it("normalizes genuine hash references without changing their bytes", () => {
    for (let value = 0; value < 256; value += 1) {
      const lower = `0x${value.toString(16).padStart(2, "0").repeat(32)}`;
      const mixed = `0x${lower.slice(2).toUpperCase()}`;
      expect(submittedTransactionHash(mixed)).toBe(lower);
      expect(submittedTransactionHash(submittedTransactionHash(mixed))).toBe(lower);
    }
  });
  it.each([
    { error: new TimeoutError({ url: reflected, body: { data: reflected } }), label: "timed out" },
    { error: new WaitForTransactionReceiptTimeoutError({ hash }), label: "timed out" },
    { error: new TransactionReceiptNotFoundError({ hash }), label: "receipt is unavailable" },
    {
      error: new ContractFunctionRevertedError({
        abi: [],
        functionName: "VERSION",
        message: reflected,
      }),
      label: "Contract call reverted",
    },
    { error: new ExecutionRevertedError({ message: reflected }), label: "Contract call reverted" },
    { error: new InsufficientFundsError({ cause: provider }), label: "insufficient funds" },
    { error: new NonceTooLowError({ cause: provider }), label: "nonce is unavailable" },
    { error: new NonceTooHighError({ cause: provider }), label: "nonce is unavailable" },
    ...[401, 403].map((status) => ({
      error: new HttpRequestError({ status, url: reflected, details: reflected }),
      label: "authentication failed",
    })),
    { error: new HttpRequestError({ status: 429, url: reflected }), label: "rate limit reached" },
    { error: new HttpRequestError({ status: 502, url: reflected }), label: "HTTP request failed" },
    { error: provider, label: "RPC request failed" },
  ])("keeps a safe category without provider text: $label", ({ error, label }) => {
    const message = publicErrorMessage(new BaseError(reflected, { cause: error }));
    expect(message).toContain(label);
    expect(message).toContain("Inspect any accepted transaction before retrying.");
    expect(message).not.toMatch(/rpc\.example|private-value|viem@|Details:|URL:/);
    expect(message).not.toContain("\u001b");
    expect(message).not.toContain(hash);
  });

  it("finds a timeout inside a generic HTTP wrapper", () => {
    const error = new HttpRequestError({
      url: reflected,
      cause: new TimeoutError({ url: reflected, body: {} }),
    });
    expect(publicErrorMessage(error)).toContain("timed out");
  });

  it("bounds cyclic and deeply nested causes without trusting class names or messages", () => {
    const cyclic = new BaseError(reflected, { name: "TimeoutError" });
    cyclic.cause = cyclic;
    expect(publicErrorMessage(cyclic)).toMatch(/^RPC request failed\./);
    let nested = new BaseError(reflected);
    for (let depth = 0; depth < 20; depth += 1)
      nested = new BaseError(reflected, { cause: nested });
    expect(publicErrorMessage(nested)).toMatch(/^RPC request failed\./);
  });

  it("preserves controlled domain, input and file errors", () => {
    const domain = new SafeReadError(
      "chain_mismatch",
      "RPC chain does not match the requested chain",
    );
    expect(publicErrorMessage(domain)).toBe(domain.message);
    expect(publicErrorMessage(new Error("Missing --out"))).toBe("Missing --out");
    expect(publicErrorMessage(new Error("EEXIST: file already exists"))).toBe(
      "EEXIST: file already exists",
    );
    expect(publicErrorMessage(undefined)).toBe("Unknown failure");
  });
});
