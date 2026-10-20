import {
  MAX_OWNER_SIGNATURES,
  ownerSignatureSchema,
  proposalSchema,
  validateOwnerSignatures,
  type OwnerSignature,
  type SafeProposal,
} from "@safu/core";
import type { Address } from "viem";
import { z } from "zod";
import { AppError, MAX_JSON_BYTES } from "../api.js";
import { displayFileName } from "../presentation-text.js";
import { parseProposalApprovalHandoff } from "../proposal-approval-handoff.js";

export const MAX_APPROVAL_FILES = 16;
export type ApprovalFile = Pick<File, "name" | "size" | "text">;
const signatureArray = z.array(ownerSignatureSchema).max(MAX_OWNER_SIGNATURES);

function ensureCurrent(isCurrent: () => boolean) {
  if (!isCurrent()) throw new AppError("The approval import is no longer active.");
}
function displayName(file: ApprovalFile) {
  return displayFileName(file.name, 80) || "Approval file";
}

export async function readApprovalFiles(
  proposal: SafeProposal,
  files: readonly ApprovalFile[],
  isCurrent: () => boolean,
): Promise<OwnerSignature[][]> {
  ensureCurrent(isCurrent);
  if (files.length === 0 || files.length > MAX_APPROVAL_FILES)
    throw new AppError("Choose between 1 and 16 approval files at a time.");
  let declared = 0;
  for (const file of files) {
    if (!Number.isSafeInteger(file.size) || file.size < 0)
      throw new AppError("An approval file has an invalid size.");
    declared += file.size;
    if (declared > MAX_JSON_BYTES)
      throw new AppError("Approval files must total 1 MiB or less per import.");
  }
  const result: OwnerSignature[][] = [];
  const proposalRoot = JSON.stringify(proposalSchema.parse(proposal));
  let bytes = 0;
  let entries = 0;
  async function read(index: number): Promise<void> {
    const file = files[index];
    if (file === undefined) return;
    ensureCurrent(isCurrent);
    let text: string;
    try {
      text = await file.text();
    } catch {
      throw new AppError(`Could not read ${displayName(file)}. Your approvals were kept.`);
    }
    ensureCurrent(isCurrent);
    if (text.length > MAX_JSON_BYTES - bytes)
      throw new AppError("Approval files must total 1 MiB or less per import.");
    bytes += new TextEncoder().encode(text).byteLength;
    if (bytes > MAX_JSON_BYTES)
      throw new AppError("Approval files must total 1 MiB or less per import.");
    let input: unknown;
    try {
      input = JSON.parse(text);
    } catch {
      throw new AppError(`${displayName(file)} is not valid JSON. Your approvals were kept.`);
    }
    let approvals: unknown;
    if (Array.isArray(input)) approvals = input;
    else {
      try {
        const handoff = parseProposalApprovalHandoff(input);
        if (JSON.stringify(handoff.proposal) !== proposalRoot)
          throw new AppError(
            `${displayName(file)} belongs to a different proposal. Your approvals were kept.`,
          );
        approvals = handoff.approvals;
      } catch (failure) {
        if (failure instanceof AppError) throw failure;
        throw new AppError(
          `${displayName(file)} must contain an approval array or a proposal handoff. Your approvals were kept.`,
        );
      }
    }
    if (!Array.isArray(approvals) || approvals.length > MAX_OWNER_SIGNATURES - entries)
      throw new AppError("Choose approval arrays with at most 256 entries in total.");
    const parsed = signatureArray.safeParse(approvals);
    if (!parsed.success)
      throw new AppError(
        `${displayName(file)} must contain an array of owner addresses and signatures. Your approvals were kept.`,
      );
    entries += parsed.data.length;
    result.push(parsed.data);
    return read(index + 1);
  }
  await read(0);
  return result;
}

/** Earlier verified material wins; repeated owners still count as one approval. */
export function mergeApprovalEntries(
  existing: readonly OwnerSignature[],
  incoming: readonly OwnerSignature[],
): OwnerSignature[] {
  const entries = new Map(existing.map((entry) => [entry.owner.toLowerCase(), entry]));
  for (const entry of incoming)
    if (!entries.has(entry.owner.toLowerCase())) entries.set(entry.owner.toLowerCase(), entry);
  if (entries.size > MAX_OWNER_SIGNATURES)
    throw new AppError("A collection holds at most 256 owners. Remove older approvals first.");
  return [...entries.values()].sort((a, b) => (BigInt(a.owner) < BigInt(b.owner) ? -1 : 1));
}

export async function verifyApprovalFiles(
  proposal: SafeProposal,
  files: readonly ApprovalFile[],
  owners: readonly Address[],
  isCurrent: () => boolean,
): Promise<OwnerSignature[]> {
  // Read and bound every file before starting signature recovery.
  const parsed = await readApprovalFiles(proposal, files, isCurrent);
  let result: OwnerSignature[] = [];
  async function verify(index: number): Promise<void> {
    const entries = parsed[index];
    if (entries === undefined) return;
    ensureCurrent(isCurrent);
    let verified: OwnerSignature[];
    try {
      verified = await validateOwnerSignatures(proposal, entries, owners, async () => {
        ensureCurrent(isCurrent);
        await new Promise<void>((finished) => setTimeout(finished, 0));
        ensureCurrent(isCurrent);
      });
    } catch {
      ensureCurrent(isCurrent);
      const file = files[index];
      throw new AppError(
        `${file ? displayName(file) : "An approval file"} has an invalid, duplicate, wrong-proposal or non-owner approval. Your approvals were kept.`,
      );
    }
    ensureCurrent(isCurrent);
    result = mergeApprovalEntries(result, verified);
    if (index + 1 < parsed.length) {
      // Signature recovery can resolve entirely through microtasks. Let browser
      // events cancel this action before starting another file's crypto work.
      await new Promise<void>((finished) => setTimeout(finished, 0));
      ensureCurrent(isCurrent);
    }
    return verify(index + 1);
  }
  await verify(0);
  return result;
}
