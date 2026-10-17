import { MAX_OWNER_SIGNATURES, type OwnerSignature, type SafeProposal } from "@safu/core";
import type { SafeImportRow } from "@safu/core/safe-import";
import { keccak256 } from "viem";
import { sourceDate } from "./activity-dates.js";
import type { BrowserExecutionPlan } from "./execution.js";
import type { SubmissionRecord } from "./submission.js";
import type { SubmissionStatusProps } from "./components/SubmissionStatus.js";

export interface TimelineSource {
  chainId: number;
  safe: SafeProposal["safe"];
  hash: SafeProposal["safeTxHash"];
  source: SafeImportRow["source"];
  candidates: readonly OwnerSignature[];
}
export interface TimelineSubmission {
  record: SubmissionRecord;
  plan?: Pick<BrowserExecutionPlan, "proposal"> | undefined;
  status: SubmissionStatusProps["status"];
  blockNumber?: string | undefined;
}
export interface TimelineEvent {
  id: string;
  kind: "proposal" | "signed" | "reported-approval" | "submitted" | "outcome";
  label: string;
  actor?: string | undefined;
  date: ReturnType<typeof sourceDate>;
  detail?: string | undefined;
  ownApproval?: boolean | undefined;
  transactionHash?: string | undefined;
  tone?: "success" | "failure" | undefined;
}
export interface TimelineInput {
  proposal: SafeProposal;
  source?: TimelineSource | undefined;
  /** Already recovered by the existing proposal approval flow; this view grants no authority. */
  checkedApprovals?: readonly OwnerSignature[] | undefined;
  ownApproval?: OwnerSignature | undefined;
  currentOwners?: readonly string[] | undefined;
  submission?: TimelineSubmission | undefined;
  now: number;
}

const matches = (
  proposal: SafeProposal,
  other: Pick<TimelineSource, "chainId" | "safe" | "hash">,
) =>
  proposal.chainId === other.chainId &&
  proposal.safe === other.safe &&
  proposal.safeTxHash === other.hash;

/** Display only. Stage order does not assert a complete historical chronology. */
export function transactionTimeline(input: TimelineInput): TimelineEvent[] {
  const { proposal, now } = input;
  const source = input.source && matches(proposal, input.source) ? input.source : undefined;
  const unknown = () => sourceDate(undefined, now);
  const events: TimelineEvent[] = [
    {
      id: "proposal",
      kind: "proposal",
      label: source ? "Created" : "Proposal opened",
      actor: source?.source.proposer,
      date: sourceDate(source?.source.submissionDate, now),
      detail: source ? "Source record" : "Creation details unavailable",
    },
  ];
  const checked = new Map(
    (input.checkedApprovals ?? [])
      .slice(0, MAX_OWNER_SIGNATURES)
      .map((entry) => [entry.owner, entry]),
  );
  const candidates = new Map<OwnerSignature["owner"], OwnerSignature[]>();
  for (const entry of source?.candidates.slice(0, MAX_OWNER_SIGNATURES) ?? []) {
    const entries = candidates.get(entry.owner) ?? [];
    entries.push(entry);
    candidates.set(entry.owner, entries);
  }
  for (const [owner] of checked) if (!candidates.has(owner)) candidates.set(owner, []);
  const metadata = new Map<string, Set<string>>();
  for (const entry of source?.source.approvalMetadata ?? []) {
    const date = sourceDate(entry.submissionDate, now);
    if (date.kind === "unknown") continue;
    const key = `${entry.owner}:${entry.signatureHash}`;
    const values = metadata.get(key) ?? new Set<string>();
    values.add(new Date(date.milliseconds).toISOString());
    metadata.set(key, values);
  }
  const approvalDate = (entries: readonly OwnerSignature[]) => {
    const dates = entries.map((entry) =>
      metadata.get(`${entry.owner}:${keccak256(entry.signature)}`),
    );
    if (!dates.length || dates.some((values) => values?.size !== 1)) return unknown();
    const distinct = new Set(dates.flatMap((values) => [...(values ?? [])]));
    const result = distinct.size === 1 ? sourceDate([...distinct][0], now) : unknown();
    return result.kind === "known" ? result : unknown();
  };
  for (const [owner, entries] of candidates) {
    const verified = checked.get(owner);
    events.push({
      id: `approval-${owner}`,
      kind: verified ? "signed" : "reported-approval",
      label: verified ? "Signed" : "Approval reported",
      actor: owner,
      date: approvalDate(verified ? [verified] : entries),
      detail: verified
        ? input.currentOwners && !input.currentOwners.includes(owner)
          ? "Signature checked · not a current owner"
          : "Signature checked"
        : "Check in Review",
      ownApproval:
        verified !== undefined &&
        verified.owner === input.ownApproval?.owner &&
        verified.signature === input.ownApproval?.signature,
    });
  }
  const tracked = input.submission;
  const plan = tracked?.plan?.proposal;
  const record = tracked?.record;
  const submitted =
    plan &&
    matches(proposal, { chainId: plan.chainId, safe: plan.safe, hash: plan.safeTxHash }) &&
    record?.chainId === proposal.chainId &&
    record.safe === proposal.safe &&
    record.status === "submitted";
  if (submitted) {
    events.push({
      id: "submitted",
      kind: "submitted",
      label: "Submitted",
      date: unknown(),
      transactionHash: record.transactionHash,
    });
    const status = tracked.status;
    if (status !== "pending")
      events.push({
        id: "outcome",
        kind: "outcome",
        label:
          status === "included"
            ? "Execution checked"
            : status === "inner-failure"
              ? "Safe execution failed"
              : status === "reverted"
                ? "Transaction reverted"
                : "Outcome unverified",
        date: unknown(),
        detail: tracked.blockNumber ? `Block ${tracked.blockNumber}` : undefined,
        tone:
          status === "included"
            ? "success"
            : status === "inner-failure" || status === "reverted"
              ? "failure"
              : undefined,
      });
  } else if (source?.source.isExecuted) {
    events.push({
      id: "reported-outcome",
      kind: "outcome",
      label: "Execution reported",
      date: sourceDate(source.source.executionDate, now),
      transactionHash: source.source.transactionHash ?? undefined,
      detail:
        source.source.isSuccessful === true
          ? "Source reports success"
          : source.source.isSuccessful === false
            ? "Source reports failure"
            : "Outcome not checked",
    });
  }
  return events;
}
