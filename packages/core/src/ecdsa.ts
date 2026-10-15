import { getAddress, recoverAddress, type Hex } from "viem";

const HALF_ORDER = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0n;

/** Internal common EOA wire rule, shared without asserting any owner membership. */
export function assertCanonicalEoaSignature(signature: Hex): void {
  if (!/^0x[0-9a-f]{130}$/.test(signature))
    throw new Error("Expected a canonical low-s EIP-712 signature with v = 27 or 28");
  const r = BigInt(`0x${signature.slice(2, 66)}`);
  const s = BigInt(`0x${signature.slice(66, 130)}`);
  const v = signature.slice(130, 132);
  if ((v !== "1b" && v !== "1c") || r === 0n || s === 0n || s > HALF_ORDER)
    throw new Error("Expected a canonical low-s EIP-712 signature with v = 27 or 28");
}

/** The caller must independently verify the complete canonical proposal digest. */
export async function recoverCanonicalEoaSigner(hash: Hex, signature: Hex) {
  assertCanonicalEoaSignature(signature);
  return getAddress(await recoverAddress({ hash, signature }));
}
