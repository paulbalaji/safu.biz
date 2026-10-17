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
import { parseProposal } from "./index.js";
import { decodeProposal, type CallExplanation, type DecodedArgument } from "./decoding.js";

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

function adminArgument(value: unknown): string | boolean {
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "string" || typeof value === "boolean") return value;
  throw new Error("Unsupported administrative argument");
}

function administrativeIntent(call: CallExplanation) {
  if (call.status === "incomplete") return undefined;
  for (const definition of administrativeCandidates) {
    if (definition.selector !== call.selector) continue;
    if (call.data.length !== 10 + definition.abi.inputs.length * 64) continue;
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
    call.status !== "incomplete" &&
    !admin &&
    administrativeCandidates.some((definition) => definition.selector === call.selector);
  const issues = call.issues
    .filter((issue) => !admin || issue.code !== "unknown_selector")
    .map((issue) => ({ ...issue }));
  if (malformedAdmin)
    issues.push({
      code: "malformed_admin_calldata",
      message: "The complete calldata is not a canonical encoding of the administrative candidate.",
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

/** Derive advisory actions from canonical bytes, never from supplied labels or decoded evidence. */
export function explainTransactionIntents(input: unknown): TransactionIntents {
  const proposal = parseProposal(input);
  const explanation = decodeProposal(proposal);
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
    chainId: proposal.chainId,
    safe: proposal.safe,
    safeTxHash: proposal.safeTxHash,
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
