import { BATCH_LIMITS, createBatchProposal, type BatchAction } from "@safu/core/batch";
import { parseSafeBuilderJson, type SafeBuilderImport } from "@safu/core/safe-builder";
import {
  createTokenTransferProposal,
  safeTransactionSchema,
  type SafeStateSnapshot,
  type SafeTokenSnapshot,
} from "@safu/core";
import type { EncodedContractCall } from "@safu/core/contract-call";
import { formatUnits } from "viem";
import { emptyContractDraft, type ContractDraft } from "./contract-draft.js";
import { displayFileName } from "./presentation-text.js";
import { nativeAmount, safeAddress, type NativeCurrency } from "./proposals.js";
import type { BuilderSourceEvidence } from "./safe-builder-import.js";

interface RowIdentity {
  id: number;
  revision: number;
}
export type BatchRow = RowIdentity &
  (
    | { kind: "native"; recipient: string; amount: string }
    | {
        kind: "token";
        token: string;
        recipient: string;
        amount: string;
        snapshot: SafeTokenSnapshot | undefined;
      }
    | { kind: "raw"; target: string; value: string; data: string }
    | { kind: "contract"; draft: ContractDraft; call: EncodedContractCall | undefined }
  );
export interface BatchDraft {
  revision: number;
  nextId: number;
  rows: BatchRow[];
  source?: BuilderSourceEvidence;
}
export function newBatchRow(id: number, kind: BatchRow["kind"] = "native"): BatchRow {
  const identity = { id, revision: 0 };
  switch (kind) {
    case "native":
      return { ...identity, kind, recipient: "", amount: "" };
    case "token":
      return { ...identity, kind, token: "", recipient: "", amount: "", snapshot: undefined };
    case "raw":
      return { ...identity, kind, target: "", value: "0", data: "0x" };
    case "contract":
      return { ...identity, kind, draft: emptyContractDraft(), call: undefined };
  }
}
export function initialBatchDraft(): BatchDraft {
  return { revision: 0, nextId: 3, rows: [newBatchRow(1), newBatchRow(2)] };
}
/** Every content/order mutation invalidates the whole proposal, including imported provenance. */
export function changeBatchRows(
  draft: BatchDraft,
  rows: BatchRow[],
  nextId = draft.nextId,
): BatchDraft {
  if (
    rows.length < BATCH_LIMITS.minActions ||
    rows.length > BATCH_LIMITS.maxActions ||
    new Set(rows.map((row) => row.id)).size !== rows.length
  )
    throw new Error("A batch needs 2–8 distinct action rows.");
  return {
    ...draft,
    revision: draft.revision + 1,
    rows,
    nextId,
    ...(draft.source ? { source: { ...draft.source, edited: true } } : {}),
  };
}
export function replaceBatchRow(
  draft: BatchDraft,
  next: BatchRow,
  expectedRevision: number,
): BatchDraft {
  const current = draft.rows.find((row) => row.id === next.id);
  if (!current || current.revision !== expectedRevision) return draft;
  return changeBatchRows(
    draft,
    draft.rows.map((row) =>
      row.id === next.id ? { ...next, revision: current.revision + 1 } : row,
    ),
  );
}
export function duplicateBatchRow(draft: BatchDraft, id: number): BatchDraft {
  if (draft.rows.length >= BATCH_LIMITS.maxActions) return draft;
  const index = draft.rows.findIndex((row) => row.id === id);
  const row = draft.rows[index];
  if (!row) return draft;
  const rows = [...draft.rows];
  rows.splice(index + 1, 0, { ...structuredClone(row), id: draft.nextId, revision: 0 });
  return changeBatchRows(draft, rows, draft.nextId + 1);
}
export function importBatchFile(
  draft: BatchDraft,
  text: string,
  fileName: string,
  scope: { chainId: number; safe: string },
  currency: NativeCurrency,
): BatchDraft {
  return importBuilderActions(draft, parseSafeBuilderJson(text, scope), text, fileName, currency);
}
export function importBuilderActions(
  draft: BatchDraft,
  parsed: SafeBuilderImport,
  text: string,
  fileName: string,
  currency: NativeCurrency,
): BatchDraft {
  if (parsed.actions.length < BATCH_LIMITS.minActions)
    throw new Error(
      "This file has one call. Open it with Import Safe JSON to review a single transaction.",
    );
  const rows: BatchRow[] = parsed.actions.map((action, index) =>
    action.data === "0x" && BigInt(action.value) > 0n
      ? {
          id: draft.nextId + index,
          revision: 0,
          kind: "native",
          recipient: action.to,
          amount: formatUnits(BigInt(action.value), currency.nativeCurrencyDecimals),
        }
      : {
          id: draft.nextId + index,
          revision: 0,
          kind: "raw",
          target: action.to,
          value: action.value,
          data: action.data,
        },
  );
  return {
    revision: draft.revision + 1,
    rows,
    nextId: draft.nextId + rows.length,
    source: {
      text,
      fileName: displayFileName(fileName, 256),
      metadata: parsed.source,
      edited: false,
    },
  };
}
export function batchRowAction(
  row: BatchRow,
  safe: SafeStateSnapshot,
  currency: NativeCurrency,
): BatchAction {
  switch (row.kind) {
    case "native": {
      const value = nativeAmount(row.amount, currency);
      if (BigInt(value) <= 0n) throw new Error("Enter a positive native amount.");
      return { to: safeAddress(row.recipient), value, data: "0x", operation: 0 };
    }
    case "raw":
      return {
        to: safeAddress(row.target),
        value: row.value,
        data: safeTransactionSchema.shape.data.parse(row.data),
        operation: 0,
      };
    case "token": {
      const snapshot = row.snapshot;
      if (
        !snapshot ||
        snapshot.chainId !== safe.chainId ||
        snapshot.safe !== safe.safe ||
        snapshot.token !== safeAddress(row.token)
      )
        throw new Error("Read the selected token's units before reviewing.");
      const result = createTokenTransferProposal({
        safe: {
          chainId: safe.chainId,
          safe: safe.safe,
          nonce: safe.nonce,
          version: safe.version,
          owners: safe.owners,
          threshold: safe.threshold,
          blockNumber: safe.blockNumber,
        },
        token: snapshot,
        recipient: row.recipient,
        amount: row.amount,
      });
      return { to: result.transaction.to, value: "0", data: result.transaction.data, operation: 0 };
    }
    case "contract": {
      if (!row.call || row.call.chainId !== safe.chainId || row.call.address !== row.draft.target)
        throw new Error("Apply this contract action before reviewing.");
      return { to: row.call.address, value: "0", data: row.call.data, operation: 0 };
    }
  }
}
/** Display attached native value without encoding/hashing all actions while typing. */
export function batchDraftNativeTotal(draft: BatchDraft, currency: NativeCurrency): string {
  let total = 0n;
  for (const row of draft.rows) {
    if (row.kind === "native") {
      const value = BigInt(nativeAmount(row.amount, currency));
      if (value <= 0n) throw new Error("Complete the positive native amounts.");
      total += value;
    } else if (row.kind === "raw")
      total += BigInt(safeTransactionSchema.shape.value.parse(row.value));
  }
  return safeTransactionSchema.shape.value.parse(total.toString());
}

export function reviewBatchDraft(
  draft: BatchDraft,
  safe: SafeStateSnapshot,
  currency: NativeCurrency,
) {
  const actions = draft.rows.map((row, index) => {
    try {
      return batchRowAction(row, safe, currency);
    } catch (cause) {
      throw new Error(
        `Action ${index + 1}${row.kind === "native" ? ` (Payment ${index + 1})` : ""}: ${cause instanceof Error ? cause.message : "Check the action."}`,
        { cause },
      );
    }
  });
  return createBatchProposal({
    chainId: safe.chainId,
    safe: safe.safe,
    nonce: safe.nonce,
    actions,
  });
}
