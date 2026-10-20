import { createProposal, type SafeStateSnapshot } from "@safu/core";
import { createBatchProposal, parseBatchAction } from "@safu/core/batch";
import { SAFE_BUILDER_LIMITS, type SafeBuilderImport } from "@safu/core/safe-builder";
import { zeroAddress } from "viem";

export interface BuilderSourceEvidence {
  text: string;
  fileName: string;
  metadata: SafeBuilderImport["source"];
  edited: boolean;
}

export interface ImportedBuilderSource {
  text: string;
  fileName: string;
  imported: SafeBuilderImport;
}

/** Refuse replacement decoding: string ABI arguments must retain their actual UTF-8 bytes. */
export function decodeSafeBuilderFile(bytes: ArrayBuffer): string {
  if (bytes.byteLength > SAFE_BUILDER_LIMITS.fileBytes)
    throw new Error("Builder files must be at most 128 KiB.");
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch (cause) {
    throw new Error("Builder files must contain valid UTF-8 JSON.", { cause });
  }
}

/** Reuse ordinary inspection with the selected Safe's nonce; importing never approves. */
export function reviewSafeBuilderImport(source: ImportedBuilderSource, safe: SafeStateSnapshot) {
  const { imported } = source;
  if (imported.scope.chainId !== safe.chainId || imported.scope.safe !== safe.safe)
    throw new Error("Builder import no longer matches the selected Safe.");
  const evidence: BuilderSourceEvidence = {
    text: source.text,
    fileName: source.fileName,
    metadata: imported.source,
    edited: false,
  };
  if (imported.actions.length !== 1)
    return {
      ...createBatchProposal({
        chainId: safe.chainId,
        safe: safe.safe,
        nonce: safe.nonce,
        actions: imported.actions,
      }),
      source: evidence,
    };
  const action = parseBatchAction(imported.actions[0]);
  return {
    source: evidence,
    actions: [action],
    total: action.value,
    proposal: createProposal({
      chainId: safe.chainId,
      safe: safe.safe,
      transaction: {
        ...action,
        nonce: safe.nonce,
        safeTxGas: "0",
        baseGas: "0",
        gasPrice: "0",
        gasToken: zeroAddress,
        refundReceiver: zeroAddress,
      },
    }),
  };
}
