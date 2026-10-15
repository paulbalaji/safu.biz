import { keccak256, toFunctionSelector, type Hex } from "viem";
import { z } from "zod";
import { safeTransactionSchema } from "./index.js";
import {
  CandidateLimit,
  decodeCanonicalFunction,
  parseSignature,
  FUNCTION_SIGNATURE_LIMITS,
  type Budget,
} from "./bounded-function.js";
export { FUNCTION_SIGNATURE_LIMITS } from "./bounded-function.js";
export type { FunctionArgumentValue } from "./bounded-function.js";
import type { FunctionArgumentValue } from "./bounded-function.js";

export const functionSelectorSchema = z.string().regex(/^0x[0-9a-f]{8}$/);
export const functionSignaturesSchema = z.strictObject({
  schemaVersion: z.literal("safu.function-signatures.v1"),
  selector: functionSelectorSchema,
  source: z.literal("4byte.directory"),
  retrievedAt: z.iso.datetime(),
  complete: z.boolean(),
  signatures: z
    .array(
      z.strictObject({
        signature: z.string().min(1).max(FUNCTION_SIGNATURE_LIMITS.signatureBytes),
        sourceRecordId: z.string().regex(/^[0-9]{1,20}$/),
      }),
    )
    .max(FUNCTION_SIGNATURE_LIMITS.records),
});
export type FunctionSignatures = z.infer<typeof functionSignaturesSchema>;
export interface FunctionCandidate {
  signature: string;
  sourceRecordId: string;
  arguments: { type: string; value: FunctionArgumentValue }[];
}
export interface FunctionCandidates {
  selector: string;
  calldataHash: Hex;
  source: FunctionSignatures["source"];
  retrievedAt: string;
  complete: boolean;
  candidates: FunctionCandidate[];
  issues: string[];
}

export function decodeFunctionCandidates(
  dataInput: unknown,
  evidenceInput: unknown,
): FunctionCandidates {
  const data = safeTransactionSchema.shape.data.parse(dataInput);
  const evidence = functionSignaturesSchema.parse(evidenceInput);
  if (data.length < 10 || data.slice(0, 10) !== evidence.selector)
    throw new Error("Signature evidence does not match the calldata selector");
  const result: FunctionCandidates = {
    selector: evidence.selector,
    calldataHash: keccak256(data),
    source: evidence.source,
    retrievedAt: evidence.retrievedAt,
    complete: evidence.complete,
    candidates: [],
    issues: [],
  };
  const issue = (message: string) => {
    result.complete = false;
    if (!result.issues.includes(message)) result.issues.push(message);
  };
  const seen = new Set<string>();
  const budget: Budget = { values: 0, output: 0, examined: 0 };
  for (const record of evidence.signatures) {
    if (seen.has(record.signature)) continue;
    if (seen.size >= FUNCTION_SIGNATURE_LIMITS.candidates) {
      issue("Only the first 32 distinct signatures were examined.");
      break;
    }
    seen.add(record.signature);
    try {
      const { abi, shapes } = parseSignature(record.signature);
      if (toFunctionSelector(abi) !== evidence.selector) {
        issue("The directory returned a signature with a different selector.");
        continue;
      }
      const args = decodeCanonicalFunction(data, { abi, shapes }, record.signature, budget);
      if (args === undefined) continue;
      result.candidates.push({
        signature: record.signature,
        sourceRecordId: record.sourceRecordId,
        arguments: args,
      });
    } catch (error) {
      if (error instanceof CandidateLimit)
        issue(`${error.message}; some interpretations were not examined.`);
      // Malformed/unsupported signatures or calldata do not make a unique match.
      else issue("Some directory signatures or calldata encodings could not be interpreted.");
    }
  }
  return result;
}
