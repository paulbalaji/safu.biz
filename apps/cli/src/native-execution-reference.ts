import {
  nativeExecutionAttachmentSchema,
  nativeExecutionAttachmentResultSchema,
} from "@safu/core/native-coordination";
import { parseProposal, type SafeProposal } from "@safu/core";
import type { Hex } from "viem";
import { nativeConnection, readNativeJson } from "./native-http.js";
export async function attachNativeExecutionReference(
  proposalInput: SafeProposal,
  transactionHash: Hex,
  baseInput: string,
  tokenEnv: string,
) {
  const proposal = parseProposal(proposalInput);
  const { base, token } = nativeConnection(baseInput, tokenEnv, "reference");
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
    const value = await readNativeJson(response, signal, 16384),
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
