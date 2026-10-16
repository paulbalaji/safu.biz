import {
  decodeEventLog,
  getAddress,
  isHash,
  parseAbi,
  toEventSelector,
  type Address,
  type Hex,
} from "viem";
import { parseProposal, type SafeProposal } from "./index.js";
import { safeVersionSchema, type SafeVersion } from "./versions.js";

const legacyEvents = parseAbi([
  "event ExecutionSuccess(bytes32 txHash, uint256 payment)",
  "event ExecutionFailure(bytes32 txHash, uint256 payment)",
]);
const indexedEvents = parseAbi([
  "event ExecutionSuccess(bytes32 indexed txHash, uint256 payment)",
  "event ExecutionFailure(bytes32 indexed txHash, uint256 payment)",
]);
const successTopic = toEventSelector("ExecutionSuccess(bytes32,uint256)");
const failureTopic = toEventSelector("ExecutionFailure(bytes32,uint256)");
const executionCapabilities = {
  "1.3.0": { indexedHash: false },
  "1.4.0": { indexedHash: true },
  "1.4.1": { indexedHash: true },
  "1.5.0": { indexedHash: true },
} satisfies Record<SafeVersion, { indexedHash: boolean }>;

/** Safe L2 inherits the corresponding base Safe's execution event layout. */
export function safeExecutionEventsAbi(version: SafeVersion) {
  return executionCapabilities[safeVersionSchema.parse(version)].indexedHash
    ? indexedEvents
    : legacyEvents;
}

export interface SafeExecutionReceipt {
  status: "success" | "reverted";
  transactionHash: Hex;
  logs: readonly {
    address: Address;
    data: Hex;
    topics: readonly Hex[];
    removed?: boolean;
  }[];
}

export type SafeExecutionOutcome =
  | { status: "included" | "inner-failure" | "reverted" }
  | {
      status: "unverified";
      reason: "missing_outcome" | "malformed_outcome" | "ambiguous_outcome" | "invalid_receipt";
    };

/**
 * Reads Safe outcome evidence only, not transaction identity, token effects or
 * finality. The version must come from fresh onchain inspection, never proposal
 * JSON. The caller separately verifies submitted transaction and canonical block.
 */
export function readSafeExecutionOutcome(
  input: SafeProposal,
  version: SafeVersion,
  receipt: SafeExecutionReceipt,
): SafeExecutionOutcome {
  const proposal = parseProposal(input);
  const selectedVersion = safeVersionSchema.parse(version);
  if (receipt.status === "reverted") return { status: "reverted" };
  if (receipt.status !== "success") return { status: "unverified", reason: "invalid_receipt" };
  const abi = safeExecutionEventsAbi(selectedVersion);
  const indexedHash = executionCapabilities[selectedVersion].indexedHash;
  const topicCount = indexedHash ? 2 : 1;
  const dataLength = indexedHash ? 66 : 130;
  let successes = 0;
  let failures = 0;
  for (const log of receipt.logs) {
    let source: Address;
    try {
      const address = log.address;
      if (typeof address !== "string" || address.length !== 42)
        return { status: "unverified", reason: "invalid_receipt" };
      source = getAddress(address);
    } catch {
      return { status: "unverified", reason: "invalid_receipt" };
    }
    if (source !== proposal.safe) continue;
    const rawTopic = log.topics[0];
    const topic: Hex | undefined =
      rawTopic === undefined ? undefined : `0x${rawTopic.slice(2).toLowerCase()}`;
    if (topic !== successTopic && topic !== failureTopic) continue;
    if (
      log.removed ||
      log.topics.length !== topicCount ||
      log.data.length !== dataLength ||
      !/^0x[0-9a-fA-F]+$/.test(log.data) ||
      !log.topics.every((value) => /^0x[0-9a-fA-F]{64}$/.test(value))
    ) {
      return { status: "unverified", reason: "malformed_outcome" };
    }
    try {
      const event = decodeEventLog({
        abi,
        topics: [topic, ...log.topics.slice(1)],
        data: log.data,
        strict: true,
      });
      if (event.args.txHash.toLowerCase() !== proposal.safeTxHash) continue;
      if (event.eventName === "ExecutionFailure") failures += 1;
      else successes += 1;
    } catch {
      return { status: "unverified", reason: "malformed_outcome" };
    }
  }
  // A delegatecall can fabricate events from the Safe address. Contradictory or
  // duplicate outcomes cannot establish either successful or failed execution.
  if (successes + failures > 1) return { status: "unverified", reason: "ambiguous_outcome" };
  if (successes === 1) return { status: "included" };
  if (failures === 1) return { status: "inner-failure" };
  return { status: "unverified", reason: "missing_outcome" };
}

/** Strict CLI wrapper: every result except one proven success still throws. */
export function assertSafeExecutionReceipt(
  input: SafeProposal,
  version: SafeVersion,
  receipt: SafeExecutionReceipt,
): void {
  if (readSafeExecutionOutcome(input, version, receipt).status !== "included") {
    const reference =
      typeof receipt.transactionHash === "string" &&
      receipt.transactionHash.length === 66 &&
      isHash(receipt.transactionHash)
        ? receipt.transactionHash
        : "the submitted transaction";
    throw new Error(
      `Safe execution failed or success evidence is missing; inspect ${reference} before retrying`,
    );
  }
}
