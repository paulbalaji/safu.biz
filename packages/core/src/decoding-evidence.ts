import { z } from "zod";
import { keccak256, type Hex } from "viem";
import {
  parseProposal,
  safeTransactionSchema,
  type ProposalExplanation,
  type CallExplanation,
} from "./index.js";
import { DECODING_LIMITS } from "./decoding.js";

export const MAX_DECODING_EVIDENCE_BYTES = 768 * 1024;
const hash = z
  .string()
  .length(66)
  .regex(/^0x[0-9a-f]{64}$/)
  .transform((value): Hex => `0x${value.slice(2)}`);
const address = z
  .string()
  .length(42)
  .pipe(z.lazy(() => safeTransactionSchema.shape.to));
const hex = z
  .string()
  .max(262146)
  .regex(/^0x(?:[0-9a-fA-F]{2})*$/)
  .transform((value): Hex => `0x${value.slice(2)}`);
const issue = z.strictObject({ code: z.string().max(64), message: z.string().max(512) });
const argument = z.strictObject({
  name: z.string().max(64),
  type: z.string().max(128),
  value: z.union([
    z.string().max(MAX_DECODING_EVIDENCE_BYTES),
    z.boolean(),
    z.array(z.string().max(262146)).max(64),
  ]),
});
const candidate = z.strictObject({
  kind: z.enum(["standard_candidate", "batch_candidate"]),
  standard: z.enum(["ERC-20", "ERC-721", "ERC-1155", "Safe MultiSend"]),
  signature: z.string().max(512),
  arguments: z.array(argument).max(16),
});
const node: z.ZodType<CallExplanation> = z.lazy(() =>
  z
    .strictObject({
      path: z.array(z.number().int().nonnegative().max(127)).max(DECODING_LIMITS.depth),
      operation: z.union([z.literal(0), z.literal(1)]),
      to: address,
      value: z.lazy(() => safeTransactionSchema.shape.value),
      data: hex,
      selector: z
        .string()
        .length(10)
        .regex(/^0x[0-9a-fA-F]{8}$/)
        .transform((value): Hex => `0x${value.slice(2)}`)
        .nullable(),
      status: z.enum(["raw", "candidate", "incomplete"]),
      candidates: z.array(candidate).max(2),
      children: z.array(node).max(DECODING_LIMITS.nodes).optional(),
      issues: z.array(issue).max(16),
    })
    .transform(({ children, ...rest }): CallExplanation => ({
      ...rest,
      ...(children === undefined ? {} : { children }),
    })),
);

// Bound traversal and allocation before a recursive schema or serialization sees unknown input.
function preflight(input: unknown): boolean {
  const seen = new Set<object>();
  const stack: { value: unknown; depth: number }[] = [{ value: input, depth: 0 }];
  let strings = 0;
  let objects = 0;
  while (stack.length) {
    const current = stack.pop();
    if (!current) return false;
    const value = current.value;
    if (typeof value === "string") {
      strings += value.length;
      if (strings > MAX_DECODING_EVIDENCE_BYTES) return false;
    } else if (value !== null && typeof value === "object") {
      if (seen.has(value) || ++objects > 8192 || current.depth > 24) return false;
      seen.add(value);
      if (Array.isArray(value)) {
        const length = value.length;
        if (length > 128) return false;
        for (let i = 0; i < length; i++) stack.push({ value: value[i], depth: current.depth + 1 });
      } else {
        const keys = Object.keys(value);
        if (keys.length > 24) return false;
        for (const key of keys) {
          strings += key.length;
          stack.push({ value: Reflect.get(value, key), depth: current.depth + 1 });
        }
      }
    } else if (
      value !== null &&
      typeof value !== "number" &&
      typeof value !== "boolean" &&
      value !== undefined
    )
      return false;
  }
  try {
    const json = JSON.stringify(input);
    let bytes = 0;
    for (const character of json) {
      const point = character.codePointAt(0) ?? 0;
      bytes += point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
      if (bytes > MAX_DECODING_EVIDENCE_BYTES) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export const decodingEvidenceSchema = z
  .unknown()
  .transform((input, context): ProposalExplanation => {
    function refuse(): never {
      context.addIssue({ code: "custom", message: "Invalid bounded decoding evidence" });
      return z.NEVER;
    }
    try {
      if (!preflight(input)) return refuse();
      const parsed = z
        .strictObject({
          schemaVersion: z.literal("safu.explanation.v1"),
          decoderVersion: z.literal("1"),
          chainId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
          safe: address,
          safeTxHash: hash,
          calldataHash: hash,
          transaction: safeTransactionSchema,
          root: node,
        })
        .safeParse(input);
      if (!parsed.success) return refuse();
      const result = parsed.data;
      const proposal = parseProposal({
        schemaVersion: "safu.proposal.v1",
        chainId: result.chainId,
        safe: result.safe,
        safeTxHash: result.safeTxHash,
        transaction: result.transaction,
      });
      if (
        result.calldataHash !== keccak256(proposal.transaction.data) ||
        result.root.path.length !== 0 ||
        result.root.to !== proposal.transaction.to ||
        result.root.operation !== proposal.transaction.operation ||
        result.root.data !== proposal.transaction.data ||
        result.root.value !== proposal.transaction.value
      )
        return refuse();
      const nodes = [{ call: result.root, depth: 0 }];
      let count = 0;
      let bytes = 0;
      while (nodes.length) {
        const current = nodes.pop();
        if (!current || ++count > DECODING_LIMITS.nodes || current.depth > DECODING_LIMITS.depth)
          return refuse();
        bytes += (current.call.data.length - 2) / 2;
        if (bytes > DECODING_LIMITS.bytes) return refuse();
        for (const call of current.call.children ?? [])
          nodes.push({ call, depth: current.depth + 1 });
      }
      return { ...result, transaction: proposal.transaction };
    } catch {
      return refuse();
    }
  });
export function parseDecodingEvidence(input: unknown): ProposalExplanation {
  return decodingEvidenceSchema.parse(input);
}
