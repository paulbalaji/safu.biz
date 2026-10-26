import {
  nativeExecutionAttachmentSchema,
  nativeExecutionAttachmentResultSchema,
} from "@safu/core/native-coordination";
import { parseProposal, type SafeProposal } from "@safu/core";
import type { Hex } from "viem";
export async function attachNativeExecutionReference(
  proposalInput: SafeProposal,
  transactionHash: Hex,
  baseInput: string,
  tokenEnv: string,
) {
  const proposal = parseProposal(proposalInput),
    base = new URL(baseInput);
  if (
    base.protocol !== "http:" ||
    base.hostname !== "127.0.0.1" ||
    !base.port ||
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    base.pathname !== "/"
  )
    throw new Error("Native reference requires an explicit owned loopback service URL.");
  if (!/^[A-Z_][A-Z0-9_]*$/.test(tokenEnv))
    throw new Error("Invalid token environment variable name.");
  const token = process.env[tokenEnv];
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token))
    throw new Error("Native reference token is unavailable.");
  const request = nativeExecutionAttachmentSchema.parse({
    schemaVersion: "safu.native-execution-reference.v1",
    scope: { chainId: proposal.chainId, safe: proposal.safe },
    safeTxHash: proposal.safeTxHash,
    transactionHash,
  });
  const path = `/api/native/v1/chains/${proposal.chainId}/safes/${proposal.safe}/proposals/${proposal.safeTxHash}/execution-reference`,
    signal = AbortSignal.timeout(10000);
  try {
    const response = await fetch(new URL(path, base), {
      method: "POST",
      redirect: "error",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(request),
      signal,
    });
    const declared = response.headers.get("content-length");
    if (
      !response.ok ||
      response.redirected ||
      (declared !== null && (!/^[0-9]+$/.test(declared) || Number(declared) > 16384))
    ) {
      await response.body?.cancel();
      throw new Error("native_response");
    }
    if (!response.body) throw new Error("native_response");
    const bytes = new Uint8Array(16384);
    let size = 0;
    await response.body.pipeTo(
      new WritableStream<Uint8Array>({
        write(chunk) {
          if (chunk.byteLength > bytes.byteLength - size) throw new Error("native_response");
          bytes.set(chunk, size);
          size += chunk.byteLength;
        },
      }),
      { signal },
    );
    const value: unknown = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, size)),
      ),
      result = nativeExecutionAttachmentResultSchema.parse(value);
    if (
      result.scope.chainId !== proposal.chainId ||
      result.scope.safe !== proposal.safe ||
      result.safeTxHash !== proposal.safeTxHash ||
      result.executionReference.transactionHash !== request.transactionHash
    )
      throw new Error("native_response_identity");
    return result;
  } catch {
    throw new Error(
      "Native reference attachment failed or its response is uncertain. Inspect the retained reference before an explicit retry.",
    );
  }
}
