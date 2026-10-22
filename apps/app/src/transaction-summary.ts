import {
  analyzeTransaction,
  type TransactionAnalysis,
  isAdministrativeIntentKind,
  isSafeCancellationProposal,
  safeTokenSnapshotSchema,
  type SafeProposal,
  type SafeTokenSnapshot,
} from "@safu/core";
import { formatUnits, getAddress, isAddress, type Address } from "viem";
import { activityFunctionCandidate, type ActivityCallEvidence } from "./activity-interpretation.js";
import { assetBalanceLabel } from "./asset-format.js";
import type { NativeCurrency } from "./proposals.js";

export interface TransactionSummary {
  title: string;
  target?: Address;
  amount?: string;
  assetIdentity?:
    | { kind: "native"; chainId: number }
    | { kind: "token"; chainId: number; token: Address };
  secondary?: string;
  secondaryCompact?: string;
  secondaryFields?: ({ label: string; address: Address } | { label: string; value: string })[];
  counterparty?: {
    address: Address;
    role: "recipient" | "approval" | "operator" | "target";
    basis: "transaction" | "calldata" | "delegatecall";
  };
  qualifiers: string[];
  status: "raw" | "candidate" | "invalid";
}
export function transactionCounterpartyLabel(
  counterparty: NonNullable<TransactionSummary["counterparty"]>,
): string {
  if (counterparty.basis === "delegatecall") return "Code at";
  if (counterparty.role === "recipient")
    return counterparty.basis === "calldata" ? "Decoded to" : "To";
  if (counterparty.role === "approval") return "Approval to";
  if (counterparty.role === "operator") return "Decoded operator";
  return "Target";
}

export interface TransactionSummaryOptions {
  nativeCurrency?: NativeCurrency | undefined;
  tokens?: readonly SafeTokenSnapshot[] | undefined;
  functionEvidence?: ActivityCallEvidence | undefined;
}

function nativeAmount(value: string, currency: NativeCurrency | undefined) {
  return currency
    ? `${assetBalanceLabel(value, currency.nativeCurrencyDecimals)} ${currency.nativeCurrencySymbol}`
    : `${value} native base units`;
}

function tokenMetadata(proposal: SafeProposal, tokens: readonly SafeTokenSnapshot[] = []) {
  if (tokens.length > 32) return undefined;
  const matching: SafeTokenSnapshot[] = [];
  for (const token of tokens) {
    const parsed = safeTokenSnapshotSchema.safeParse(token);
    if (
      parsed.success &&
      parsed.data.chainId === proposal.chainId &&
      parsed.data.safe === proposal.safe &&
      parsed.data.token === proposal.transaction.to
    )
      matching.push(parsed.data);
  }
  const first = matching[0];
  if (
    matching.some((entry) => entry.decimals !== first?.decimals || entry.symbol !== first?.symbol)
  )
    return undefined;
  return first;
}

function stringArgument(
  candidate: TransactionAnalysis["explanation"]["root"]["candidates"][number],
  index: number,
) {
  const value = candidate.arguments[index]?.value;
  return typeof value === "string" ? value : undefined;
}

/** Exact display units from observed metadata; neither token behavior nor effects are verified. */
export function observedTokenTransferAmount(
  analysis: TransactionAnalysis,
  tokens: readonly SafeTokenSnapshot[] = [],
): string | undefined {
  const { proposal, explanation } = analysis;
  const root = explanation.root;
  const candidate = root.candidates[0];
  if (
    root.operation !== 0 ||
    root.status === "incomplete" ||
    root.candidates.length !== 1 ||
    candidate?.signature !== "transfer(address,uint256)"
  )
    return undefined;
  const quantity = stringArgument(candidate, 1);
  const metadata = tokenMetadata(proposal, tokens);
  if (quantity === undefined || metadata?.decimals === undefined || metadata.decimals === null)
    return undefined;
  const [integer = "0", fraction] = formatUnits(BigInt(quantity), metadata.decimals).split(".");
  const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${grouped}${fraction ? `.${fraction}` : ""} ${metadata.symbol ?? "tokens"}`;
}

function counterpartyArgument(
  candidate: TransactionAnalysis["explanation"]["root"]["candidates"][number],
  index: number,
  role: "recipient" | "approval" | "operator",
): Pick<TransactionSummary, "counterparty"> {
  const argument = candidate.arguments[index];
  return argument?.type === "address" &&
    typeof argument.value === "string" &&
    isAddress(argument.value, { strict: true })
    ? { counterparty: { address: getAddress(argument.value), role, basis: "calldata" } }
    : {};
}

const callCount = (count: number) => `${count} decoded ${count === 1 ? "call" : "calls"}`;

function safeAdministrativeSummary(
  intent: TransactionAnalysis["intents"]["actions"][number],
): Pick<TransactionSummary, "secondary" | "secondaryCompact" | "secondaryFields"> | undefined {
  const fields: readonly (readonly [string, string])[] | undefined =
    intent.kind === "safe_owner_add" || intent.kind === "safe_owner_remove"
      ? [
          ["owner", "Owner"],
          ["threshold", "Threshold"],
        ]
      : intent.kind === "safe_owner_replace"
        ? [
            ["oldOwner", "Owner to replace"],
            ["newOwner", "New owner"],
          ]
        : intent.kind === "safe_module_disable"
          ? [["module", "Module"]]
          : undefined;
  if (!fields) return undefined;
  const full: string[] = [];
  const compact: string[] = [];
  const secondaryFields: NonNullable<TransactionSummary["secondaryFields"]> = [];
  for (const [name, label] of fields) {
    const argument = intent.arguments.find((entry) => entry.name === name);
    if (!argument || typeof argument.value !== "string") return undefined;
    if (argument.type === "address" && isAddress(argument.value, { strict: true })) {
      const address = getAddress(argument.value);
      full.push(`${label}: ${address}`);
      compact.push(`${label}: ${address.slice(0, 6)}…${address.slice(-4)}`);
      secondaryFields.push({ label, address });
    } else if (
      name === "threshold" &&
      argument.type === "uint256" &&
      /^\d+$/u.test(argument.value)
    ) {
      full.push(`${label}: ${argument.value}`);
      compact.push(`${label}: ${argument.value}`);
      secondaryFields.push({ label, value: argument.value });
    } else return undefined;
  }
  // Linked-list predecessor pointers remain in canonical intent/raw details.
  // These calldata labels do not assert current owner or module membership.
  return { secondary: full.join(" · "), secondaryCompact: compact.join(" · "), secondaryFields };
}

function administrativeSecondary(
  intent: TransactionAnalysis["intents"]["actions"][number],
): string {
  if (intent.kind.startsWith("upgrade_") || intent.kind.startsWith("timelock_"))
    return intent.arguments
      .filter((argument) =>
        ["implementation", "proxy", "target", "setup", "payload", "operationId"].includes(
          argument.name,
        ),
      )
      .map((argument) =>
        argument.type === "bytes" && typeof argument.value === "string"
          ? `${argument.name}: ${(argument.value.length - 2) / 2} bytes`
          : `${argument.name}: ${argument.value}`,
      )
      .join(" · ");
  return intent.arguments.map((argument) => `${argument.name}: ${argument.value}`).join(" · ");
}

/** Presentation of canonical calldata candidates, never a simulation or interface attestation. */
export function summarizeTransaction(
  input: unknown,
  options: TransactionSummaryOptions = {},
): TransactionSummary {
  let analysis: TransactionAnalysis;
  try {
    analysis = analyzeTransaction(input);
  } catch {
    return { title: "Transaction", qualifiers: ["Invalid proposal"], status: "invalid" };
  }
  return summarizeTransactionAnalysis(analysis, options);
}

export function summarizeTransactionAnalysis(
  analysis: TransactionAnalysis,
  options: TransactionSummaryOptions = {},
): TransactionSummary {
  const { proposal, explanation } = analysis;
  const root = explanation.root;
  const candidate = root.candidates[0];
  const qualifiers = candidate ? ["Calldata interpretation; contract behavior unverified"] : [];
  const base: TransactionSummary = {
    title: "Contract call",
    target: root.to,
    counterparty: { address: root.to, role: "target", basis: "transaction" },
    status: candidate ? "candidate" : "raw",
    qualifiers,
  };
  if (root.data === "0x" && root.to === proposal.safe && isSafeCancellationProposal(proposal))
    return {
      ...base,
      title: "On-chain rejection",
      secondary: `Replaces proposals at #${proposal.transaction.nonce}`,
      qualifiers: ["Only one proposal at this nonce can execute"],
    };
  if (root.operation === 1) {
    qualifiers.push("Runs target code in the Safe's context");
    if (root.value !== "0") qualifiers.push("Raw value is not forwarded");
    return {
      ...base,
      title: "Delegatecall",
      counterparty: { address: root.to, role: "target", basis: "delegatecall" },
      ...(root.value === "0"
        ? {}
        : { amount: `Raw value: ${nativeAmount(root.value, options.nativeCurrency)}` }),
      ...(candidate?.kind === "batch_candidate"
        ? {
            secondary: `${root.status === "incomplete" ? "Incomplete" : "Possible"} batch · ${callCount(root.children?.length ?? 0)}`,
          }
        : { secondary: root.selector ?? "No calldata" }),
    };
  }
  if (root.value !== "0") {
    base.amount = nativeAmount(root.value, options.nativeCurrency);
    base.assetIdentity = { kind: "native", chainId: proposal.chainId };
    if (root.data !== "0x") qualifiers.push("Attached native value");
  }
  if (root.data === "0x")
    return {
      ...base,
      title: root.value === "0" ? "Call address" : "Native transfer",
      counterparty: {
        address: root.to,
        role: root.value === "0" ? "target" : "recipient",
        basis: "transaction",
      },
    };
  if (!candidate && root.status !== "incomplete") {
    const intent = analysis.intents.actions[0];
    if (intent && isAdministrativeIntentKind(intent.kind))
      return {
        ...base,
        title: intent.title,
        ...(safeAdministrativeSummary(intent) ?? { secondary: administrativeSecondary(intent) }),
        status: "candidate",
        qualifiers: [...qualifiers, ...intent.qualifiers],
      };
    const match = activityFunctionCandidate(proposal, options.functionEvidence);
    if (match)
      return {
        ...base,
        title: match.signature.split("(")[0] ?? "Contract call",
        secondary: match.signature,
        status: "candidate",
        qualifiers: [
          ...qualifiers,
          options.functionEvidence &&
          "kind" in options.functionEvidence &&
          options.functionEvidence.kind === "contract"
            ? "Source-associated target ABI; behavior and effects unverified"
            : options.functionEvidence &&
                "kind" in options.functionEvidence &&
                options.functionEvidence.kind === "implementation"
              ? "Source-associated implementation ABI; execution effects unverified"
              : "4byte.directory encoding candidate; target and effects unverified",
        ],
      };
  }
  if (!candidate || root.status === "incomplete") {
    if (root.status === "incomplete") qualifiers.push("Incomplete or malformed calldata");
    return { ...base, ...(root.selector ? { secondary: root.selector } : {}) };
  }
  if (candidate.kind === "batch_candidate") {
    qualifiers.push("Batch implementation and execution context unverified");
    return {
      ...base,
      title: "Possible batch",
      secondary: callCount(root.children?.length ?? 0),
    };
  }
  const destination = stringArgument(candidate, 0);
  const quantity = stringArgument(candidate, 1);
  if (candidate.signature === "transfer(address,uint256)" && quantity !== undefined) {
    const metadata = tokenMetadata(proposal, options.tokens);
    const amount =
      metadata?.decimals === undefined || metadata.decimals === null
        ? `${quantity} token base units`
        : `${assetBalanceLabel(quantity, metadata.decimals)} ${metadata.symbol ?? "tokens"}`;
    return {
      ...base,
      title: "Token transfer",
      ...counterpartyArgument(candidate, 0, "recipient"),
      amount,
      assetIdentity: { kind: "token", chainId: proposal.chainId, token: root.to },
      ...(destination ? { secondary: `To ${destination}` } : {}),
      qualifiers: [
        ...qualifiers,
        ...(base.amount ? [`Attached native value: ${base.amount}`] : []),
        ...(metadata?.symbol ? ["Contract-reported token symbol and decimals"] : []),
      ],
    };
  }
  if (candidate.signature === "approve(address,uint256)")
    return {
      ...base,
      title: "Approval",
      ...counterpartyArgument(candidate, 0, "approval"),
      secondary: `${quantity} units or token ID · ${destination}`,
      secondaryCompact: `${quantity} units or token ID`,
      qualifiers: [...qualifiers, "ERC-20 allowance or ERC-721 token approval"],
    };
  if (candidate.signature === "transferFrom(address,address,uint256)")
    return {
      ...base,
      title: "Transfer",
      ...counterpartyArgument(candidate, 1, "recipient"),
      secondary: `${stringArgument(candidate, 2)} units or token ID · To ${quantity}`,
      secondaryCompact: `${stringArgument(candidate, 2)} units or token ID`,
      qualifiers: [...qualifiers, "ERC-20 or ERC-721 interpretation"],
    };
  if (candidate.signature === "setApprovalForAll(address,bool)")
    return {
      ...base,
      title: candidate.arguments[1]?.value === true ? "Enable operator" : "Revoke operator",
      ...counterpartyArgument(candidate, 0, "operator"),
      ...(destination ? { secondary: destination } : {}),
      qualifiers: [...qualifiers, "ERC-721 or ERC-1155 interpretation"],
    };
  if (candidate.standard === "ERC-721")
    return {
      ...base,
      title: "NFT transfer",
      ...counterpartyArgument(candidate, 1, "recipient"),
      secondary: `Token #${stringArgument(candidate, 2)} · To ${quantity}`,
      secondaryCompact: `Token #${stringArgument(candidate, 2)}`,
    };
  if (candidate.signature === "safeTransferFrom(address,address,uint256,uint256,bytes)")
    return {
      ...base,
      title: "NFT transfer",
      ...counterpartyArgument(candidate, 1, "recipient"),
      secondary: `${stringArgument(candidate, 3)} units of #${stringArgument(candidate, 2)} · To ${quantity}`,
      secondaryCompact: `${stringArgument(candidate, 3)} units of #${stringArgument(candidate, 2)}`,
    };
  if (candidate.signature === "safeBatchTransferFrom(address,address,uint256[],uint256[],bytes)") {
    const ids = candidate.arguments[2]?.value;
    const amounts = candidate.arguments[3]?.value;
    if (!Array.isArray(ids) || !Array.isArray(amounts) || ids.length !== amounts.length)
      return {
        ...base,
        title: "Malformed token batch",
        qualifiers: [...qualifiers, "Token ID and quantity counts differ"],
      };
    return {
      ...base,
      title: "NFT batch transfer",
      ...counterpartyArgument(candidate, 1, "recipient"),
      secondary: `${ids.length} token IDs · To ${quantity}`,
      secondaryCompact: `${ids.length} token IDs`,
    };
  }
  return { ...base, ...(root.selector ? { secondary: root.selector } : {}) };
}
