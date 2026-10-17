import {
  decodeFunctionData,
  encodeFunctionData,
  getAddress,
  keccak256,
  parseAbiItem,
  toFunctionSelector,
  toFunctionSignature,
  type AbiFunction,
  type Address,
  type Hex,
} from "viem";
import { parseProposal, type SafeTransaction } from "./index.js";

export const DECODING_LIMITS = Object.freeze({
  nodes: 128,
  depth: 4,
  bytes: 256 * 1024,
  array: 64,
});

export interface DecodingIssue {
  code: string;
  message: string;
}
export interface DecodedArgument {
  name: string;
  type: string;
  value: string | boolean | string[];
}
export interface CallCandidate {
  kind: "standard_candidate" | "batch_candidate";
  standard: "ERC-20" | "ERC-721" | "ERC-1155" | "Safe MultiSend";
  signature: string;
  arguments: DecodedArgument[];
}
export interface CallExplanation {
  path: number[];
  operation: 0 | 1;
  to: Address;
  value: string;
  data: Hex;
  selector: Hex | null;
  status: "raw" | "candidate" | "incomplete";
  candidates: CallCandidate[];
  children?: CallExplanation[];
  issues: DecodingIssue[];
}
export interface ProposalExplanation {
  schemaVersion: "safu.explanation.v1";
  decoderVersion: "1";
  chainId: number;
  safe: Address;
  safeTxHash: Hex;
  calldataHash: Hex;
  transaction: SafeTransaction;
  root: CallExplanation;
}

type Definition = { standard: CallCandidate["standard"]; abi: AbiFunction };
const definitions: readonly Definition[] = [
  { standard: "ERC-20", abi: parseAbiItem("function transfer(address recipient, uint256 amount)") },
  { standard: "ERC-20", abi: parseAbiItem("function approve(address spender, uint256 amount)") },
  { standard: "ERC-721", abi: parseAbiItem("function approve(address approved, uint256 tokenId)") },
  {
    standard: "ERC-20",
    abi: parseAbiItem("function transferFrom(address from, address to, uint256 amount)"),
  },
  {
    standard: "ERC-721",
    abi: parseAbiItem("function transferFrom(address from, address to, uint256 tokenId)"),
  },
  {
    standard: "ERC-721",
    abi: parseAbiItem("function setApprovalForAll(address operator, bool approved)"),
  },
  {
    standard: "ERC-1155",
    abi: parseAbiItem("function setApprovalForAll(address operator, bool approved)"),
  },
  {
    standard: "ERC-721",
    abi: parseAbiItem("function safeTransferFrom(address from, address to, uint256 tokenId)"),
  },
  {
    standard: "ERC-721",
    abi: parseAbiItem(
      "function safeTransferFrom(address from, address to, uint256 tokenId, bytes data)",
    ),
  },
  {
    standard: "ERC-1155",
    abi: parseAbiItem(
      "function safeTransferFrom(address from, address to, uint256 id, uint256 amount, bytes data)",
    ),
  },
  {
    standard: "ERC-1155",
    abi: parseAbiItem(
      "function safeBatchTransferFrom(address from, address to, uint256[] ids, uint256[] amounts, bytes data)",
    ),
  },
  { standard: "Safe MultiSend", abi: parseAbiItem("function multiSend(bytes transactions)") },
];
const candidates = definitions.map((definition) => ({
  ...definition,
  selector: toFunctionSelector(definition.abi),
  signature: toFunctionSignature(definition.abi),
}));
const size = (data: Hex) => (data.length - 2) / 2;

function issue(node: CallExplanation, code: string, message: string) {
  if (!node.issues.some((entry) => entry.code === code)) node.issues.push({ code, message });
}
function incomplete(node: CallExplanation, code: string, message: string) {
  node.status = "incomplete";
  issue(node, code, message);
}
function wordAt(hex: string, offset: number): bigint | undefined {
  if (offset < 0 || offset > hex.length / 2 - 32) return undefined;
  return BigInt(`0x${hex.slice(offset * 2, offset * 2 + 64)}`);
}

// The supported ABI table has only bytes and uint256[] dynamic fields. Validate
// their spans/counts before entering viem, whose generic decoder is permissive.
function preflight(data: Hex, abi: AbiFunction): DecodingIssue | undefined {
  const hex = data.slice(10);
  for (const [index, parameter] of abi.inputs.entries()) {
    if (parameter.type !== "bytes" && parameter.type !== "uint256[]") continue;
    const offset = wordAt(hex, index * 32);
    if (
      offset === undefined ||
      offset % 32n !== 0n ||
      offset < BigInt(abi.inputs.length * 32) ||
      offset > BigInt(Math.max(0, hex.length / 2 - 32))
    )
      return { code: "malformed_calldata", message: "A dynamic argument has an invalid offset." };
    const length = wordAt(hex, Number(offset));
    if (length === undefined)
      return { code: "malformed_calldata", message: "A dynamic argument has no length word." };
    if (parameter.type === "uint256[]" && length > BigInt(DECODING_LIMITS.array))
      return {
        code: "array_limit",
        message: "A dynamic array exceeds the 64 element decoding limit.",
      };
    const bytes = parameter.type === "uint256[]" ? length * 32n : length;
    if (bytes > BigInt(hex.length / 2) - offset - 32n)
      return {
        code: "malformed_calldata",
        message: "A dynamic argument extends beyond the calldata.",
      };
  }
  return undefined;
}

function argumentValue(value: unknown): DecodedArgument["value"] {
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (Array.isArray(value) && value.every((entry: unknown) => typeof entry === "bigint"))
    return value.map((entry: bigint) => entry.toString());
  throw new Error("Unsupported built-in argument type");
}

type RawCall = Pick<CallExplanation, "operation" | "to" | "value" | "data">;
interface Budget {
  nodes: number;
  bytes: number;
}

function readCall(raw: RawCall, path: number[], budget: Budget): CallExplanation {
  budget.nodes += 1;
  const node: CallExplanation = {
    ...raw,
    path,
    selector: size(raw.data) >= 4 ? `0x${raw.data.slice(2, 10)}` : null,
    status: "raw",
    candidates: [],
    issues: [],
  };
  if (raw.operation === 1)
    issue(
      node,
      "delegatecall_context",
      "Delegatecall executes target code in the caller's context. The raw value is not a separate native transfer.",
    );
  if (budget.bytes + size(raw.data) > DECODING_LIMITS.bytes) {
    incomplete(
      node,
      "byte_limit",
      "The shared decoding byte limit was reached; raw calldata is preserved.",
    );
    return node;
  }
  budget.bytes += size(raw.data);
  if (raw.data === "0x") return node;
  const matching = candidates.filter((candidate) => candidate.selector === node.selector);
  if (matching.length === 0) {
    issue(
      node,
      "unknown_selector",
      "No built-in candidate matches these bytes. Other interpretations may exist.",
    );
    return node;
  }
  let failure: DecodingIssue | undefined;
  for (const definition of matching) {
    const malformed = preflight(raw.data, definition.abi);
    if (malformed) {
      failure = malformed;
      continue;
    }
    try {
      const decoded = decodeFunctionData({ abi: [definition.abi], data: raw.data });
      const encoded = encodeFunctionData({
        abi: [definition.abi],
        functionName: definition.abi.name,
        args: decoded.args,
      });
      if (encoded !== raw.data) {
        failure = {
          code: "malformed_calldata",
          message: "The complete calldata is not a canonical encoding of this candidate.",
        };
        continue;
      }
      const args = decoded.args ?? [];
      node.candidates.push({
        kind: definition.standard === "Safe MultiSend" ? "batch_candidate" : "standard_candidate",
        standard: definition.standard,
        signature: definition.signature,
        arguments: definition.abi.inputs.map((input, index) => ({
          name: input.name || `argument${index}`,
          type: input.type,
          value: argumentValue(args[index]),
        })),
      });
    } catch {
      failure = {
        code: "malformed_calldata",
        message: "The calldata does not fit the built-in candidate encoding.",
      };
    }
  }
  if (node.candidates.length === 0) {
    incomplete(
      node,
      failure?.code ?? "malformed_calldata",
      failure?.message ?? "The calldata could not be decoded.",
    );
    return node;
  }
  node.status = "candidate";
  for (const candidate of node.candidates) {
    if (
      candidate.signature === "safeBatchTransferFrom(address,address,uint256[],uint256[],bytes)"
    ) {
      const ids = candidate.arguments[2]?.value;
      const amounts = candidate.arguments[3]?.value;
      if (Array.isArray(ids) && Array.isArray(amounts) && ids.length !== amounts.length)
        issue(
          node,
          "standard_constraint",
          "ERC-1155 requires equal token ID and amount array lengths; these arrays differ.",
        );
    }
  }
  issue(
    node,
    "unverified_candidates",
    "These are possible interpretations of calldata. Target identity, behavior and other selector collisions are unverified.",
  );
  const batch = node.candidates.find((candidate) => candidate.kind === "batch_candidate");
  if (batch) {
    issue(
      node,
      "batch_context",
      "Possible MultiSend: the implementation is unverified. General MultiSend requires delegatecall; MultiSendCallOnly permits only CALL entries.",
    );
    if (raw.operation === 0)
      issue(
        node,
        "batch_call_context",
        "This possible batch uses CALL. General MultiSend rejects ordinary CALL; MultiSendCallOnly would make inner calls from the batcher's execution address, not the account calling it.",
      );
    const packed = batch.arguments[0]?.value;
    if (path.length >= DECODING_LIMITS.depth && packed !== "0x") {
      incomplete(
        node,
        "depth_limit",
        "The nested decoding depth limit was reached; raw batch bytes are preserved.",
      );
    } else if (typeof packed === "string" && packed.startsWith("0x")) {
      expandBatch(node, packed, budget);
    }
  }
  return node;
}

// Independent implementation of the public packed layout. No upstream
// implementation code is copied. Strict framing is not an execution simulator.
function expandBatch(node: CallExplanation, packed: string, budget: Budget) {
  node.children = [];
  const hex = packed.slice(2);
  const length = hex.length / 2;
  let offset = 0;
  while (offset < length) {
    if (length - offset < 85) {
      incomplete(
        node,
        "malformed_batch",
        `Truncated packed header at byte ${offset}; raw batch bytes are preserved.`,
      );
      return;
    }
    const operation = Number.parseInt(hex.slice(offset * 2, offset * 2 + 2), 16);
    const value = wordAt(hex, offset + 21);
    const dataLength = wordAt(hex, offset + 53);
    if (
      (operation !== 0 && operation !== 1) ||
      value === undefined ||
      dataLength === undefined ||
      dataLength > BigInt(length - offset - 85)
    ) {
      incomplete(
        node,
        "malformed_batch",
        `Invalid packed operation or payload length at byte ${offset}; raw batch bytes are preserved.`,
      );
      return;
    }
    if (budget.nodes >= DECODING_LIMITS.nodes) {
      incomplete(
        node,
        "node_limit",
        `The shared 128 call limit was reached at packed byte ${offset}; the unexpanded bytes remain in this raw batch.`,
      );
      return;
    }
    const dataStart = offset + 85;
    const end = dataStart + Number(dataLength);
    const to = getAddress(`0x${hex.slice(offset * 2 + 2, offset * 2 + 42)}`);
    const child = readCall(
      { operation, to, value: value.toString(), data: `0x${hex.slice(dataStart * 2, end * 2)}` },
      [...node.path, node.children.length],
      budget,
    );
    if (to === "0x0000000000000000000000000000000000000000")
      issue(
        child,
        "zero_batch_target",
        "Some MultiSend versions replace zero target with the current execution address. The batcher version and execution context are unverified.",
      );
    if (operation === 1)
      issue(
        node,
        "call_only_conflict",
        "This packed delegatecall would be forbidden by MultiSendCallOnly. The batcher variant is unverified.",
      );
    node.children.push(child);
    if (child.status === "incomplete") node.status = "incomplete";
    offset = end;
  }
}

/** Explain validated bytes without network access, mutation, or signing authority. */
export function decodeProposal(input: unknown): ProposalExplanation {
  return decodeCanonicalProposal(input).explanation;
}

/** Internal shared boundary: validate once and retain the exact canonical proposal. */
export function decodeCanonicalProposal(input: unknown) {
  const proposal = parseProposal(input);
  const explanation: ProposalExplanation = {
    schemaVersion: "safu.explanation.v1",
    decoderVersion: "1",
    chainId: proposal.chainId,
    safe: proposal.safe,
    safeTxHash: proposal.safeTxHash,
    calldataHash: keccak256(proposal.transaction.data),
    transaction: proposal.transaction,
    root: readCall(proposal.transaction, [], { nodes: 0, bytes: 0 }),
  };
  return { proposal, explanation };
}
