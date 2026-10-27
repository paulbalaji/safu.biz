import {
  NATIVE_COORDINATION_LIMITS,
  nativeCoordinationRecordSchema,
  nativeCoordinationScopeSchema,
} from "@safu/core/native-coordination";
import { proposalSchema } from "@safu/core";
import { nativeConnection, readNativeJson } from "./native-http.js";

/** One retained record. Historical admissions and references grant no current authority. */
export async function getNativeProposal(
  scopeInput: unknown,
  hashInput: unknown,
  baseInput: string,
  tokenEnv: string,
) {
  let refusedStatus: number | undefined;
  try {
    const scope = nativeCoordinationScopeSchema.parse(scopeInput);
    const safeTxHash = proposalSchema.shape.safeTxHash.parse(hashInput);
    if (tokenEnv === "SAFU_PRIVATE_KEY") throw new Error("native_token_env");
    const { base, token } = nativeConnection(baseInput, tokenEnv, "get");
    const signal = AbortSignal.timeout(10000);
    const path = `/api/native/v1/chains/${scope.chainId}/safes/${scope.safe}/proposals/${safeTxHash}`;
    const response = await fetch(new URL(path, base), {
      method: "GET",
      redirect: "error",
      headers: { authorization: `Bearer ${token}`, accept: "application/json" },
      signal,
    });
    if (response.status !== 200) refusedStatus = response.status;
    if (
      response.status !== 200 ||
      response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !==
        "application/json" ||
      response.headers.get("cache-control")?.trim().toLowerCase() !== "no-store"
    ) {
      await response.body?.cancel();
      throw new Error("native_response");
    }
    const record = nativeCoordinationRecordSchema.parse(
      await readNativeJson(response, signal, 1048576),
    );
    signal.throwIfAborted();
    if (
      record.proposal.chainId !== scope.chainId ||
      record.proposal.safe !== scope.safe ||
      record.proposal.safeTxHash !== safeTxHash ||
      Buffer.byteLength(JSON.stringify(record), "utf8") > NATIVE_COORDINATION_LIMITS.recordBytes
    )
      throw new Error("native_response_identity_or_bytes");
    return record;
  } catch {
    const status = refusedStatus === undefined ? "" : ` (HTTP ${refusedStatus})`;
    throw new Error(`Native retained proposal could not be read${status}. No request was retried.`);
  }
}
