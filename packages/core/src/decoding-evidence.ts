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
      safeTxGas: z.lazy(() => safeTransactionSchema.shape.safeTxGas).optional(),
      baseGas: z.lazy(() => safeTransactionSchema.shape.baseGas).optional(),
      gasPrice: z.lazy(() => safeTransactionSchema.shape.gasPrice).optional(),
      gasToken: address.optional(),
      refundReceiver: address.optional(),
      nonce: z.lazy(() => safeTransactionSchema.shape.nonce).optional(),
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
function snapshot(input: unknown): unknown {
  const seen = new Set<object>();
  let strings = 0;
  let visited = 0;
  function copy(value: unknown, depth: number): unknown {
    if (++visited > 32768 || depth > 24) throw new Error("Evidence work limit");
    if (typeof value === "string") {
      strings += value.length;
      if (strings > MAX_DECODING_EVIDENCE_BYTES) throw new Error("Evidence string limit");
      return value;
    }
    if (
      value === null ||
      typeof value === "number" ||
      typeof value === "boolean" ||
      value === undefined
    )
      return value;
    if (typeof value !== "object" || seen.has(value)) throw new Error("Invalid evidence object");
    seen.add(value);
    if (Array.isArray(value)) {
      const length = value.length;
      if (length > 128) throw new Error("Evidence array limit");
      const result: unknown[] = [];
      for (let i = 0; i < length; i++) result.push(copy(value[i], depth + 1));
      return result;
    }
    const keys = Object.keys(value);
    if (keys.length > 24) throw new Error("Evidence object limit");
    const result: Record<string, unknown> = {};
    for (const key of keys) {
      strings += key.length;
      Object.defineProperty(result, key, {
        enumerable: true,
        configurable: true,
        writable: true,
        value: copy(Reflect.get(value, key), depth + 1),
      });
    }
    return result;
  }
  const result = copy(input, 0);
  const json = JSON.stringify(result);
  let bytes = 0;
  for (const character of json) {
    const point = character.codePointAt(0) ?? 0;
    bytes += point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
    if (bytes > MAX_DECODING_EVIDENCE_BYTES) throw new Error("Evidence byte limit");
  }
  // Bound the call tree before recursive schema evaluation.
  if (result !== null && typeof result === "object" && "root" in result) {
    const stack = [{ value: result.root, depth: 0 }];
    let nodes = 0;
    while (stack.length) {
      const current = stack.pop();
      if (!current || ++nodes > DECODING_LIMITS.nodes || current.depth > DECODING_LIMITS.depth)
        throw new Error("Evidence call limit");
      if (
        current.value !== null &&
        typeof current.value === "object" &&
        "children" in current.value &&
        Array.isArray(current.value.children)
      )
        for (const child of current.value.children)
          stack.push({ value: child, depth: current.depth + 1 });
    }
  }
  return result;
}

export const decodingEvidenceSchema = z
  .unknown()
  .transform((input, context): ProposalExplanation => {
    function refuse(): never {
      context.addIssue({ code: "custom", message: "Invalid bounded decoding evidence" });
      return z.NEVER;
    }
    try {
      const cloned = snapshot(input);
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
        .safeParse(cloned);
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
      for (const field of [
        "safeTxGas",
        "baseGas",
        "gasPrice",
        "gasToken",
        "refundReceiver",
        "nonce",
      ] as const) {
        const value: unknown = Reflect.get(result.root, field);
        if (value !== undefined && value !== proposal.transaction[field]) return refuse();
      }
      const nodes: { call: CallExplanation; depth: number; path: number[] }[] = [
        { call: result.root, depth: 0, path: [] },
      ];
      let count = 0;
      let bytes = 0;
      while (nodes.length) {
        const current = nodes.pop();
        if (!current || ++count > DECODING_LIMITS.nodes || current.depth > DECODING_LIMITS.depth)
          return refuse();
        if (
          current.call.path.length !== current.path.length ||
          current.call.path.some((part, index) => part !== current.path[index])
        )
          return refuse();
        bytes += (current.call.data.length - 2) / 2;
        if (bytes > DECODING_LIMITS.bytes) return refuse();
        (current.call.children ?? []).forEach((call, index) => {
          nodes.push({ call, depth: current.depth + 1, path: [...current.path, index] });
        });
      }
      return { ...result, transaction: proposal.transaction };
    } catch {
      return refuse();
    }
  });
export function parseDecodingEvidence(input: unknown): ProposalExplanation {
  return decodingEvidenceSchema.parse(input);
}
