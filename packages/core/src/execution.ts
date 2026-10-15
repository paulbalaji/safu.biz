import {
  decodeEventLog,
  getAddress,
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

/** The version must come from fresh onchain inspection, never proposal JSON. */
export function assertSafeExecutionReceipt(
  input: SafeProposal,
  version: SafeVersion,
  receipt: SafeExecutionReceipt,
): void {
  const proposal = parseProposal(input);
  const selectedVersion = safeVersionSchema.parse(version);
  const abi = safeExecutionEventsAbi(selectedVersion);
  const indexedHash = executionCapabilities[selectedVersion].indexedHash;
  const topicCount = indexedHash ? 2 : 1;
  const dataLength = indexedHash ? 66 : 130;
  const failure = () =>
    new Error(
      `Safe execution failed or success evidence is missing; inspect ${receipt.transactionHash} before retrying`,
    );
  if (receipt.status !== "success") throw failure();
  let successes = 0;
  for (const log of receipt.logs) {
    if (getAddress(log.address) !== proposal.safe) continue;
    const [topic, ...rest] = log.topics;
    if (topic !== successTopic && topic !== failureTopic) continue;
    if (log.removed || log.topics.length !== topicCount || log.data.length !== dataLength)
      throw failure();
    const event = decodeEventLog({ abi, topics: [topic, ...rest], data: log.data, strict: true });
    if (event.args.txHash.toLowerCase() !== proposal.safeTxHash) continue;
    if (event.eventName === "ExecutionFailure") throw failure();
    successes += 1;
  }
  // More than one matching outcome can include a fabricated event from a delegatecall.
  if (successes !== 1) throw failure();
}
