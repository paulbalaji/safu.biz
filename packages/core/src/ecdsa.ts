import { getAddress, hashMessage, recoverAddress, type Hex } from "viem";

const ORDER = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const HALF_ORDER = ORDER / 2n;
const TYPED_ERROR = "Expected a canonical low-s EIP-712 signature with v = 27 or 28";
const SAFE_ERROR = "Expected a canonical low-s Safe EOA signature with v = 27, 28, 31 or 32";

function assertWire(signature: Hex, allowNative: boolean): void {
  const message = allowNative ? SAFE_ERROR : TYPED_ERROR;
  if (
    typeof signature !== "string" ||
    signature.length !== 132 ||
    !/^0x[0-9a-f]{130}$/.test(signature)
  )
    throw new Error(message);
  const r = BigInt(`0x${signature.slice(2, 66)}`);
  const s = BigInt(`0x${signature.slice(66, 130)}`);
  const v = signature.slice(130, 132);
  if (
    (v !== "1b" && v !== "1c" && !(allowNative && (v === "1f" || v === "20"))) ||
    r === 0n ||
    r >= ORDER ||
    s === 0n ||
    s > HALF_ORDER
  )
    throw new Error(message);
}

/** Deliberately EIP-712-only: publication and typed signing result boundaries use this rule. */
export function assertCanonicalEoaSignature(signature: Hex): void {
  assertWire(signature, false);
}

/** Safe's two EOA wire modes; no owner membership or signing-method claim. */
export function assertSafeEoaSignature(signature: Hex): void {
  assertWire(signature, true);
}

/** The caller must independently verify the complete canonical proposal digest. */
export async function recoverCanonicalEoaSigner(hash: Hex, signature: Hex) {
  assertCanonicalEoaSignature(signature);
  return getAddress(await recoverAddress({ hash, signature }));
}

/** Select exactly one digest from native v; preserve the original bytes outside recovery. */
export async function recoverSafeEoaSigner(hash: Hex, signature: Hex) {
  assertSafeEoaSignature(signature);
  if (typeof hash !== "string" || hash.length !== 66 || !/^0x[0-9a-fA-F]{64}$/.test(hash))
    throw new Error("Expected a 32-byte canonical Safe transaction hash");
  const v = signature.slice(130, 132);
  const native = v === "1f" || v === "20";
  const recoverySignature: Hex = native
    ? `0x${signature.slice(2, 130)}${v === "1f" ? "1b" : "1c"}`
    : signature;
  const digest = native ? hashMessage({ raw: hash }) : hash;
  return getAddress(await recoverAddress({ hash: digest, signature: recoverySignature }));
}
