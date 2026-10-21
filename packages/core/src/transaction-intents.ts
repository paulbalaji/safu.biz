import {
  decodeFunctionData,
  encodeFunctionData,
  keccak256,
  parseAbiItem,
  toFunctionSelector,
  toFunctionSignature,
  type AbiFunction,
  type Address,
  type Hex,
} from "viem";
import type { SafeProposal } from "./index.js";
import {
  decodeCanonicalProposal,
  type ProposalExplanation,
  type CallExplanation,
  type DecodedArgument,
  DECODING_LIMITS,
} from "./decoding.js";

export type TransactionIntentKind =
  | "safe_owner_add"
  | "safe_owner_remove"
  | "safe_owner_replace"
  | "safe_threshold"
  | "safe_module_enable"
  | "safe_module_disable"
  | "safe_guard"
  | "safe_fallback"
  | "ownable_transfer"
  | "ownable_renounce"
  | "ownable_accept"
  | "access_role_grant"
  | "access_role_revoke"
  | "access_role_renounce"
  | "upgrade_implementation"
  | "upgrade_setup"
  | "upgrade_proxy"
  | "upgrade_proxy_setup"
  | "timelock_schedule"
  | "timelock_execute"
  | "timelock_schedule_batch"
  | "timelock_execute_batch"
  | "timelock_cancel"
  | "token_transfer"
  | "token_approval"
  | "operator_approval"
  | "batch"
  | "native_transfer"
  | "contract_call";

export interface TransactionIntentAction {
  path: number[];
  operation: 0 | 1;
  target: Address;
  value: string;
  data: Hex;
  calldataHash: Hex;
  kind: TransactionIntentKind;
  title: string;
  basis: "calldata_encoding";
  interpretations: { standard: string; signature: string }[];
  arguments: DecodedArgument[];
  qualifiers: string[];
  issues: { code: string; message: string }[];
}

export interface TransactionIntents {
  schemaVersion: "safu.transaction-intents.v1";
  chainId: number;
  safe: Address;
  safeTxHash: Hex;
  calldataHash: Hex;
  /** Complete bounded structural expansion, not complete knowledge of contract behavior. */
  structuralComplete: boolean;
  unknownCalls: number;
  advisory: string;
  /** Preorder: each wrapper is followed by its encoded children in their encoded order. */
  actions: TransactionIntentAction[];
}

type AdministrativeDefinition = { kind: TransactionIntentKind; title: string; abi: AbiFunction };
const safeDefinitions: readonly AdministrativeDefinition[] = [
  {
    kind: "safe_owner_add",
    title: "Add Safe owner",
    abi: parseAbiItem("function addOwnerWithThreshold(address owner, uint256 threshold)"),
  },
  {
    kind: "safe_owner_remove",
    title: "Remove Safe owner",
    abi: parseAbiItem("function removeOwner(address prevOwner, address owner, uint256 threshold)"),
  },
  {
    kind: "safe_owner_replace",
    title: "Replace Safe owner",
    abi: parseAbiItem("function swapOwner(address prevOwner, address oldOwner, address newOwner)"),
  },
  {
    kind: "safe_threshold",
    title: "Change Safe threshold",
    abi: parseAbiItem("function changeThreshold(uint256 threshold)"),
  },
  {
    kind: "safe_module_enable",
    title: "Enable Safe module",
    abi: parseAbiItem("function enableModule(address module)"),
  },
  {
    kind: "safe_module_disable",
    title: "Disable Safe module",
    abi: parseAbiItem("function disableModule(address prevModule, address module)"),
  },
  {
    kind: "safe_guard",
    title: "Change Safe guard",
    abi: parseAbiItem("function setGuard(address guard)"),
  },
  {
    kind: "safe_fallback",
    title: "Change Safe fallback handler",
    abi: parseAbiItem("function setFallbackHandler(address handler)"),
  },
];
const administrativeDefinitions = [
  ...safeDefinitions.map((definition) => ({ ...definition, standard: "Safe" })),
  {
    kind: "ownable_transfer",
    title: "Request ownership transfer",
    standard: "Ownable",
    abi: parseAbiItem("function transferOwnership(address newOwner)"),
  },
  {
    kind: "ownable_renounce",
    title: "Request ownership renunciation",
    standard: "Ownable",
    abi: parseAbiItem("function renounceOwnership()"),
  },
  {
    kind: "ownable_accept",
    title: "Request ownership acceptance",
    standard: "Ownable",
    abi: parseAbiItem("function acceptOwnership()"),
  },
  {
    kind: "access_role_grant",
    title: "Request role grant",
    standard: "AccessControl",
    abi: parseAbiItem("function grantRole(bytes32 role, address account)"),
  },
  {
    kind: "access_role_revoke",
    title: "Request role revocation",
    standard: "AccessControl",
    abi: parseAbiItem("function revokeRole(bytes32 role, address account)"),
  },
  {
    kind: "access_role_renounce",
    title: "Request role renunciation",
    standard: "AccessControl",
    abi: parseAbiItem("function renounceRole(bytes32 role, address callerConfirmation)"),
  },
  {
    kind: "upgrade_implementation",
    title: "Request implementation upgrade",
    standard: "Upgrade interface",
    abi: parseAbiItem("function upgradeTo(address implementation)"),
  },
  {
    kind: "upgrade_setup",
    title: "Request upgrade and setup call",
    standard: "Upgrade interface",
    abi: parseAbiItem("function upgradeToAndCall(address implementation, bytes setup)"),
  },
  {
    kind: "upgrade_proxy",
    title: "Request proxy upgrade",
    standard: "ProxyAdmin interface",
    abi: parseAbiItem("function upgrade(address proxy, address implementation)"),
  },
  {
    kind: "upgrade_proxy_setup",
    title: "Request proxy upgrade and setup call",
    standard: "ProxyAdmin interface",
    abi: parseAbiItem(
      "function upgradeAndCall(address proxy, address implementation, bytes setup)",
    ),
  },
  {
    kind: "timelock_schedule",
    title: "Request timelock scheduling",
    standard: "TimelockController",
    abi: parseAbiItem(
      "function schedule(address target, uint256 value, bytes payload, bytes32 predecessor, bytes32 salt, uint256 delay)",
    ),
  },
  {
    kind: "timelock_execute",
    title: "Request timelock execution",
    standard: "TimelockController",
    abi: parseAbiItem(
      "function execute(address target, uint256 value, bytes payload, bytes32 predecessor, bytes32 salt)",
    ),
  },
  {
    kind: "timelock_schedule_batch",
    title: "Request timelock batch scheduling",
    standard: "TimelockController",
    abi: parseAbiItem(
      "function scheduleBatch(address[] targets, uint256[] values, bytes[] payloads, bytes32 predecessor, bytes32 salt, uint256 delay)",
    ),
  },
  {
    kind: "timelock_execute_batch",
    title: "Request timelock batch execution",
    standard: "TimelockController",
    abi: parseAbiItem(
      "function executeBatch(address[] targets, uint256[] values, bytes[] payloads, bytes32 predecessor, bytes32 salt)",
    ),
  },
  {
    kind: "timelock_cancel",
    title: "Request timelock cancellation",
    standard: "TimelockController",
    abi: parseAbiItem("function cancel(bytes32 operationId)"),
  },
] satisfies readonly (AdministrativeDefinition & { standard: string })[];

/** Known administrative encodings, not verified contract identities or permissions. */
export function isAdministrativeIntentKind(kind: TransactionIntentKind | undefined): boolean {
  return administrativeDefinitions.some((definition) => definition.kind === kind);
}

const administrativeCandidates = administrativeDefinitions.map((definition) => ({
  ...definition,
  selector: toFunctionSelector(definition.abi),
  signature: toFunctionSignature(definition.abi),
}));

function adminArgument(value: unknown): DecodedArgument["value"] {
  if (Array.isArray(value) && value.length <= DECODING_LIMITS.array)
    return value.map((entry: unknown) => {
      if (typeof entry === "bigint") return entry.toString();
      if (typeof entry === "string") return entry;
      throw new Error("Unsupported administrative array argument");
    });
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "string" || typeof value === "boolean") return value;
  throw new Error("Unsupported administrative argument");
}

// Validate all three canonical array tails before any dynamic ABI decoding allocates.
// Offsets/counts stay bigint until bounded by the existing byte/array limits.
function timelockBatchEncodingFits(data: Hex, head: number): boolean {
  const bytes = (data.length - 10) / 2;
  const word = (at: number) => {
    if (at < 0 || at + 32 > bytes) throw new Error("Truncated timelock array");
    return BigInt("0x" + data.slice(10 + at * 2, 74 + at * 2));
  };
  try {
    if (word(0) !== BigInt(head)) return false;
    const count = word(head);
    if (count > BigInt(DECODING_LIMITS.array)) return false;
    const length = Number(count);
    const values = head + 32 + length * 32;
    const payloads = values + 32 + length * 32;
    if (
      word(32) !== BigInt(values) ||
      word(values) !== count ||
      word(64) !== BigInt(payloads) ||
      word(payloads) !== count
    )
      return false;
    const base = payloads + 32;
    let cursor = base + length * 32;
    for (let index = 0; index < length; index++) {
      if (word(base + index * 32) !== BigInt(cursor - base)) return false;
      const size = word(cursor);
      if (size > BigInt(bytes - cursor - 32)) return false;
      cursor += 32 + Number(((size + 31n) / 32n) * 32n);
      if (cursor > bytes) return false;
    }
    return cursor === bytes;
  } catch {
    return false;
  }
}

// Other supported administrative ABIs have at most one dynamic bytes parameter.
// Bound its complete canonical tail before viem can allocate or decode it.
function administrativeEncodingFits(data: Hex, abi: AbiFunction): boolean {
  const bytes = (data.length - 2) / 2;
  const head = abi.inputs.length * 32;
  if (bytes > DECODING_LIMITS.bytes || bytes < 4 + head) return false;
  if (abi.name === "scheduleBatch" || abi.name === "executeBatch")
    return timelockBatchEncodingFits(data, head);
  const dynamicIndex = abi.inputs.findIndex((input) => input.type === "bytes");
  if (dynamicIndex === -1) return bytes === 4 + head;
  const word = (offset: number) => BigInt(`0x${data.slice(10 + offset * 2, 74 + offset * 2)}`);
  const offset = word(dynamicIndex * 32);
  // Canonical ABI places the sole dynamic tail immediately after the complete head.
  if (offset !== BigInt(head) || offset % 32n !== 0n || bytes < 4 + head + 32) return false;
  const length = word(head);
  const available = BigInt(bytes - 4 - head - 32);
  if (length > available) return false;
  const paddedLength = ((length + 31n) / 32n) * 32n;
  return paddedLength === available;
}

function administrativeIntent(call: CallExplanation) {
  if (call.status === "incomplete") return undefined;
  for (const definition of administrativeCandidates) {
    if (definition.selector !== call.selector) continue;
    if (!administrativeEncodingFits(call.data, definition.abi)) continue;
    try {
      const decoded = decodeFunctionData({ abi: [definition.abi], data: call.data });
      if (
        encodeFunctionData({
          abi: [definition.abi],
          functionName: definition.abi.name,
          args: decoded.args,
        }) !== call.data
      )
        continue;
      const args = decoded.args ?? [];
      return {
        kind: definition.kind,
        title: definition.title,
        interpretations: [{ standard: definition.standard, signature: definition.signature }],
        arguments: definition.abi.inputs.map((input, index) => ({
          name: input.name || `argument${index}`,
          type: input.type,
          value: adminArgument(args[index]),
        })),
      };
    } catch {
      // A matching selector does not establish a valid encoding or contract behavior.
    }
  }
  return undefined;
}

function candidateKind(call: CallExplanation): {
  kind: TransactionIntentKind;
  title: string;
} {
  const first = call.candidates[0];
  if (first?.kind === "batch_candidate") return { kind: "batch", title: "Possible batch" };
  if (first?.signature === "approve(address,uint256)")
    return { kind: "token_approval", title: "Approve allowance or token" };
  if (first?.signature === "setApprovalForAll(address,bool)")
    return {
      kind: "operator_approval",
      title: first.arguments[1]?.value === true ? "Enable token operator" : "Revoke token operator",
    };
  if (
    first &&
    /^(?:transfer|transferFrom|safeTransferFrom|safeBatchTransferFrom)\(/.test(first.signature)
  )
    return { kind: "token_transfer", title: "Transfer tokens" };
  if (call.data === "0x" && call.value !== "0" && call.operation === 0)
    return { kind: "native_transfer", title: "Send native asset" };
  return { kind: "contract_call", title: call.operation === 1 ? "Delegatecall" : "Contract call" };
}

function parameters(call: CallExplanation): DecodedArgument[] {
  const first = call.candidates[0];
  if (!first) return [];
  return first.arguments.map((argument, index) => ({
    ...argument,
    name:
      (first.signature === "approve(address,uint256)" && index === 1) ||
      (first.signature === "transferFrom(address,address,uint256)" && index === 2)
        ? "amountOrTokenId"
        : argument.name,
    value: Array.isArray(argument.value) ? [...argument.value] : argument.value,
  }));
}

function action(call: CallExplanation): TransactionIntentAction {
  const admin = administrativeIntent(call);
  const interpreted = admin ?? candidateKind(call);
  const qualifiers: string[] = [];
  if (admin) {
    const standard = admin.interpretations[0]?.standard;
    qualifiers.push(
      `Possible ${standard} administrative encoding; target identity is unverified. Selector collisions can encode unrelated behavior.`,
    );
    if (admin.kind.startsWith("upgrade_")) {
      qualifiers.push(
        "Upgrade interface, implementation code, storage compatibility and caller-dependent proxy dispatch are unverified.",
      );
      if (admin.kind === "upgrade_implementation")
        qualifiers.push("This encoding may also target a beacon affecting multiple proxies.");
      const setup = admin.arguments.find((argument) => argument.name === "setup")?.value;
      if (typeof setup === "string" && setup !== "0x")
        qualifiers.push(
          "Encoded setup code may run in proxy storage. Review the exact bytes; no initializer identity or effects are established.",
        );
      if (setup === "0x")
        qualifiers.push(
          "Empty setup bytes do not establish identical behavior across upgrade interface versions.",
        );
    }
    if (admin.kind === "timelock_schedule" || admin.kind === "timelock_schedule_batch")
      qualifiers.push(
        "Scheduling requests a future operation; it does not execute the encoded payload. Delay is a duration in seconds, not an execution timestamp.",
      );
    if (admin.kind === "timelock_execute" || admin.kind === "timelock_execute_batch")
      qualifiers.push(
        call.operation === 1
          ? "Safe DELEGATECALL does not establish ordinary timelock execution. Readiness, predecessor completion, permissions, funding and execution effects are unverified."
          : "Requests the encoded CALL from the timelock context. Readiness, predecessor completion, permissions, funding and execution effects are unverified.",
      );
    if (admin.kind === "timelock_schedule_batch" || admin.kind === "timelock_execute_batch")
      qualifiers.push(
        "Targets, values and opaque payloads are paired by array index in encoded order. These are timelock-context CALL requests, not immediate Safe calls; payloads are not expanded or verified.",
      );
    if (admin.kind === "timelock_cancel")
      qualifiers.push(
        "Only an operation ID is encoded; no target, payload or cancellation outcome is established.",
      );
    if (admin.kind === "ownable_transfer")
      qualifiers.push(
        "The target may transfer ownership immediately or start a pending two-step transfer. A zero new owner may revert or cancel a pending transfer; behavior is unverified.",
      );
    if (admin.kind === "ownable_renounce")
      qualifiers.push(
        "If accepted, owner-only access may be lost; current ownership is unverified.",
      );
    if (admin.kind === "ownable_accept")
      qualifiers.push(
        "No new owner is encoded; pending ownership and caller eligibility are unverified.",
      );
    if (standard === "AccessControl")
      qualifiers.push(
        "Role IDs are literal bytes; role privileges and current membership are unverified.",
      );
    if (admin.kind === "access_role_renounce")
      qualifiers.push(
        "The address is caller confirmation, not a replacement administrator; effective caller is unverified.",
      );
  }
  if (call.operation === 1)
    qualifiers.push("Delegatecall uses the caller's storage; raw value is not a native transfer.");
  if (call.path.length) qualifiers.push("Encoded child; parent wrapper behavior is unverified.");
  if (
    interpreted.kind === "token_approval" &&
    call.candidates[0]?.arguments[1]?.value === ((1n << 256n) - 1n).toString()
  )
    qualifiers.push("Maximum ERC-20 allowance or ERC-721 token ID; token standard is ambiguous.");
  const malformedAdmin =
    call.status !== "incomplete" && !admin
      ? administrativeCandidates.find((definition) => definition.selector === call.selector)
      : undefined;
  const issues = call.issues
    .filter((issue) => !admin || issue.code !== "unknown_selector")
    .map((issue) => ({ ...issue }));
  if (malformedAdmin)
    issues.push({
      code: "malformed_admin_calldata",
      message:
        malformedAdmin.kind === "timelock_schedule_batch" ||
        malformedAdmin.kind === "timelock_execute_batch"
          ? "Timelock batch interpretation is unavailable for malformed or over-budget arrays; original calldata is retained."
          : "The complete calldata is not a canonical encoding of the administrative candidate.",
    });
  return {
    path: [...call.path],
    operation: call.operation,
    target: call.to,
    value: call.value,
    data: call.data,
    calldataHash: keccak256(call.data),
    ...interpreted,
    title:
      call.operation === 1 && interpreted.title !== "Delegatecall"
        ? `Delegatecall: ${interpreted.title}`
        : interpreted.title,
    basis: "calldata_encoding",
    interpretations:
      admin?.interpretations ??
      call.candidates.map(({ standard, signature }) => ({ standard, signature })),
    arguments: admin?.arguments ?? parameters(call),
    qualifiers,
    issues,
  };
}

type Immutable<T> = T extends object ? { readonly [K in keyof T]: Immutable<T[K]> } : T;

/** One immutable local interpretation; never execution or signing authority. */
export interface TransactionAnalysis {
  readonly proposal: Immutable<SafeProposal>;
  readonly explanation: Immutable<ProposalExplanation>;
  readonly intents: Immutable<TransactionIntents>;
}

function freezeAnalysisValue(value: unknown): void {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeAnalysisValue(child);
    Object.freeze(value);
  }
}

/** Validate/hash and decode once. No supplied explanation or intent evidence is accepted. */
export function analyzeTransaction(input: unknown): TransactionAnalysis {
  const { proposal, explanation } = decodeCanonicalProposal(input);
  // Summary fast paths need no intents; other consumers share one immutable projection.
  // Freeze before exposure so later caller mutation cannot alter the deferred interpretation.
  freezeAnalysisValue(proposal);
  freezeAnalysisValue(explanation);
  let intents: TransactionIntents | undefined;
  return Object.freeze({
    proposal,
    explanation,
    get intents() {
      if (!intents) {
        intents = deriveTransactionIntents(explanation);
        freezeAnalysisValue(intents);
      }
      return intents;
    },
  });
}

/** Derive advisory actions from canonical bytes, never from supplied labels or decoded evidence. */
export function explainTransactionIntents(input: unknown): TransactionIntents {
  return deriveTransactionIntents(decodeCanonicalProposal(input).explanation);
}

function deriveTransactionIntents(explanation: ProposalExplanation): TransactionIntents {
  const actions: TransactionIntentAction[] = [];
  let structuralComplete = true;
  function visit(call: CallExplanation) {
    if (call.status === "incomplete") structuralComplete = false;
    actions.push(action(call));
    for (const child of call.children ?? []) visit(child);
  }
  visit(explanation.root);
  return {
    schemaVersion: "safu.transaction-intents.v1",
    chainId: explanation.chainId,
    safe: explanation.safe,
    safeTxHash: explanation.safeTxHash,
    calldataHash: explanation.calldataHash,
    structuralComplete:
      structuralComplete &&
      !actions.some((entry) =>
        entry.issues.some((issue) => issue.code === "malformed_admin_calldata"),
      ),
    unknownCalls: actions.filter((entry) => entry.kind === "contract_call").length,
    advisory:
      "Possible intent inferred from calldata. Contract identity, execution effects and current authority are unverified.",
    actions,
  };
}
