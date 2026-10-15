import {
  getAddress,
  isAddress,
  isHex,
  keccak256,
  type Address,
  type Hash,
  type PublicClient,
} from "viem";
import { safeVersionSchema, type SafeVersion } from "./versions.js";

export type SafeRuntimeClient = Pick<PublicClient, "getCode" | "getStorageAt">;
export type SafeRuntimeAttestationInput = {
  client: SafeRuntimeClient;
  safe: Address;
  expectedVersion: SafeVersion;
  blockNumber: bigint;
  signal?: { throwIfAborted(): void };
};
export type SafeRuntimeAttestation = {
  safe: Address;
  version: SafeVersion;
  variant: "Safe" | "SafeL2";
  proxyCodeHash: Hash;
  singleton: Address;
  singletonCodeHash: Hash;
  blockNumber: bigint;
};

export class UnsupportedSafeRuntimeError extends Error {
  readonly code = "unsupported_safe_runtime";

  constructor(message: string) {
    super(message);
    this.name = "UnsupportedSafeRuntimeError";
  }
}

// Exact official release runtime hashes, including compiler metadata. Provenance:
// docs/contracts-runtime-provenance.json. Proxy release is independent of the
// singleton release: legitimate migrations can retain an older proxy.
const proxyHashes = new Set([
  "0xb89c1b3bdf2cf8827818646bce9a8f6e372885f8c55e5c07acbd307cb133b000",
  "0xd7d408ebcd99b2b70be43e20253d6d92a8ea8fab29bd3be7f55b10032331fb4c",
  "0x4e381985ca68b3e5d27b4425fa581c19cf33146d3f887a3cfca96f55528ea46f",
]);
const singletonHashes: ReadonlyMap<string, { version: SafeVersion; variant: "Safe" | "SafeL2" }> =
  new Map([
    [
      "0xbba688fbdb21ad2bb58bc320638b43d94e7d100f6f3ebaab0a4e4de6304b1c2e",
      { version: "1.3.0", variant: "Safe" },
    ],
    [
      "0x21842597390c4c6e3c1239e434a682b054bd9548eee5e9b1d6a4482731023c0f",
      { version: "1.3.0", variant: "SafeL2" },
    ],
    [
      "0x1fe2df852ba3299d6534ef416eefa406e56ced995bca886ab7a553e6d0c5e1c4",
      { version: "1.4.1", variant: "Safe" },
    ],
    [
      "0xb1f926978a0f44a2c0ec8fe822418ae969bd8c3f18d61e5103100339894f81ff",
      { version: "1.4.1", variant: "SafeL2" },
    ],
    [
      "0xdda019cbd7c867a533a2a86e5c53434fdc50b13122b5a5ddb4a8df61b31c20f2",
      { version: "1.5.0", variant: "Safe" },
    ],
    [
      "0x180193227186ccb85316c94db1f0d156ed932b14712cfaac78901899178572dc",
      { version: "1.5.0", variant: "SafeL2" },
    ],
  ]);

function runtimeHash(value: unknown, maxBytes: number, subject: string): Hash {
  if (
    !isHex(value, { strict: true }) ||
    value.length < 4 ||
    value.length > 2 + maxBytes * 2 ||
    !/^0x(?:[a-fA-F0-9]{2})+$/.test(value)
  ) {
    throw new UnsupportedSafeRuntimeError(`Invalid or unsupported ${subject} runtime`);
  }
  return keccak256(value);
}

/**
 * Recognizes exact released EVM code, not account configuration or official
 * deployment addresses. The caller must bind this client to the requested chain
 * and freshly inspect owners, threshold, nonce and contract hash at this block.
 * Cancellation prevents subsequent reads; the client's transport owns in-flight
 * RPC cancellation. Recognition does not authorize a transaction or survive an
 * implementation change after this snapshot.
 */
export async function attestSafeRuntime(
  input: SafeRuntimeAttestationInput,
): Promise<SafeRuntimeAttestation> {
  const { client, expectedVersion, blockNumber, signal } = input;
  signal?.throwIfAborted();
  if (!isAddress(input.safe, { strict: true })) {
    throw new UnsupportedSafeRuntimeError("Invalid Safe runtime attestation address or checksum");
  }
  const safe = getAddress(input.safe);
  if (
    typeof blockNumber !== "bigint" ||
    blockNumber < 0n ||
    !safeVersionSchema.safeParse(expectedVersion).success ||
    expectedVersion === "1.4.0"
  ) {
    throw new UnsupportedSafeRuntimeError(
      "Missing or unsupported Safe runtime attestation context",
    );
  }
  const at = { address: safe, blockNumber };
  const proxyCode = await client.getCode(at);
  signal?.throwIfAborted();
  const proxyCodeHash = runtimeHash(proxyCode, 171, "proxy");
  if (!proxyHashes.has(proxyCodeHash)) {
    throw new UnsupportedSafeRuntimeError("Unrecognized Safe proxy runtime");
  }
  const slot: unknown = await client.getStorageAt({ ...at, slot: "0x0" });
  signal?.throwIfAborted();
  if (typeof slot !== "string" || !/^0x[a-fA-F0-9]{64}$/.test(slot)) {
    throw new UnsupportedSafeRuntimeError("Invalid Safe singleton storage");
  }
  // Both historical masked SLOAD and newer DELEGATECALL use the low160 bits.
  // Nonzero upper96 bits do not change the delegated address.
  const singleton = getAddress(`0x${slot.slice(-40)}`);
  if (singleton === "0x0000000000000000000000000000000000000000") {
    throw new UnsupportedSafeRuntimeError("Missing Safe singleton");
  }
  const singletonCode = await client.getCode({ address: singleton, blockNumber });
  signal?.throwIfAborted();
  const singletonCodeHash = runtimeHash(singletonCode, 24_576, "singleton");
  const recognized = singletonHashes.get(singletonCodeHash);
  if (!recognized || recognized.version !== expectedVersion) {
    throw new UnsupportedSafeRuntimeError("Unrecognized or mismatched Safe singleton runtime");
  }
  return { safe, ...recognized, proxyCodeHash, singleton, singletonCodeHash, blockNumber };
}
