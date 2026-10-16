import {
  getAddress,
  isAddress,
  toEventSelector,
  toHex,
  zeroAddress,
  type PublicClient,
  type Hex,
} from "viem";
import { z } from "zod";
import { safeTransactionSchema } from "./index.js";
import {
  approvalReferencesSchema,
  recoverEoaSignaturePublication,
  type ApprovalReadOptions,
} from "./approval-publication.js";
import {
  blockSchema,
  boundedPublicationBytes,
  parsePublicationContext,
  parsePublicationReceipt,
  publicationReferenceSchema,
  type PublicationReference,
} from "./publication-evidence.js";
import { recoverProposalPublication, MAX_PROPOSAL_ENVELOPE_BYTES } from "./publication.js";

export const PUBLICATION_HISTORY_LIMITS = {
  blocks: 10,
  logs: 32,
  receipts: 8,
  receiptDataBytes: 3 * 1024 * 1024,
  resultBytes: 1024 * 1024,
} as const;
const UINT256_MAX = (1n << 256n) - 1n;
// Pipeline stops oversized strings before grammar/BigInt, and reuses the canonical uint256 rule.
const decimal = z.string().max(78).pipe(safeTransactionSchema.shape.nonce);
const address = z
  .string()
  .length(42)
  .pipe(
    z
      .string()
      .refine((value) => isAddress(value, { strict: true }), "Invalid address or checksum")
      .transform((value) => getAddress(value)),
  )
  .refine((value) => value !== zeroAddress, "Address must be nonzero");
export const publicationHistoryScopeSchema = z
  .strictObject({
    chainId: publicationReferenceSchema.shape.chainId,
    safe: address,
    proposalPublisher: address,
    approvalPublisher: address,
    fromBlock: decimal,
    toBlock: decimal,
  })
  .transform((scope, context) => {
    // Transforms run only after every field validated; malformed child strings never reach BigInt.
    if (
      BigInt(scope.toBlock) < BigInt(scope.fromBlock) ||
      BigInt(scope.toBlock) - BigInt(scope.fromBlock) >= BigInt(PUBLICATION_HISTORY_LIMITS.blocks)
    ) {
      context.addIssue({ code: "custom", message: "Select between one and ten inclusive blocks" });
      return z.NEVER;
    }
    return scope;
  });
export type PublicationHistoryScope = z.infer<typeof publicationHistoryScopeSchema>;
export type PublicationHistoryClient = Pick<
  PublicClient,
  "request" | "getTransactionReceipt" | "getBlock"
>;
export type PublicationHistoryOptions = ApprovalReadOptions;
export class PublicationHistoryError extends Error {
  readonly code = "invalid_history";
  constructor(message: string) {
    super(message);
    this.name = "PublicationHistoryError";
  }
}
const proposalTopic = toEventSelector("ProposalPublished(address,bytes32,bytes32,bytes)");
const approvalTopic = toEventSelector("EoaSignaturePublishedV1(address,bytes32,address,bytes)");
const hash = publicationReferenceSchema.shape.transactionHash;
const quantity = z
  .string()
  .max(66)
  .regex(/^0x(?:0|[1-9a-fA-F][0-9a-fA-F]*)$/)
  .transform((value) => BigInt(value));
const index = quantity
  .refine((value) => value <= BigInt(Number.MAX_SAFE_INTEGER), "Invalid log index")
  .transform((value) => Number(value));
const rawLogSchema = z.object({
  address,
  topics: z
    .unknown()
    .refine((value) => Array.isArray(value) && value.length === 4, {
      error: "Expected four publication topics",
      abort: true,
    })
    .pipe(z.array(hash)),
  data: boundedPublicationBytes(MAX_PROPOSAL_ENVELOPE_BYTES + 64),
  removed: z.literal(false),
  transactionHash: hash,
  blockHash: hash,
  blockNumber: quantity,
  transactionIndex: index,
  logIndex: index,
});
type HistoryLog = z.infer<typeof rawLogSchema>;
type Header = z.infer<typeof blockSchema>;
type Receipt = ReturnType<typeof parsePublicationReceipt>["receipt"];
type ProposalPublication = ReturnType<typeof recoverProposalPublication>;
type ApprovalPublication = Omit<
  Awaited<ReturnType<typeof recoverEoaSignaturePublication>>,
  "evidence"
>;
type Rejected = { reference: PublicationReference; code: "invalid_proposal" | "invalid_signature" };
interface PageBase {
  scope: PublicationHistoryScope;
  coverage: {
    status: "rpc-reported-range";
    anchor: { blockNumber: string; blockHash: Header["hash"] };
    nextFromBlock: string | null;
  };
  publisherStatus: "unattested";
  currentStateStatus: "unverified";
  rejected: Rejected[];
  duplicates: { exact: number; alternate: number };
}
export interface PublishedProposalsPage extends PageBase {
  publications: ProposalPublication[];
}
export interface PublishedEoaSignaturesPage extends PageBase {
  proposal: ProposalPublication["proposal"];
  proposalPublication: {
    reference: PublicationReference;
    inclusion: ProposalPublication["inclusion"];
  };
  approvals: ApprovalPublication[];
  references?: z.infer<typeof approvalReferencesSchema>;
}
function fail(message: string): never {
  throw new PublicationHistoryError(message);
}
function reference(scope: PublicationHistoryScope, log: HistoryLog): PublicationReference {
  return {
    chainId: scope.chainId,
    publisher: log.address,
    transactionHash: log.transactionHash,
    logIndex: log.logIndex,
  };
}
function compare(left: HistoryLog, right: HistoryLog) {
  return left.blockNumber < right.blockNumber
    ? -1
    : left.blockNumber > right.blockNumber
      ? 1
      : left.transactionIndex - right.transactionIndex || left.logIndex - right.logIndex;
}
// All output fields are bounded ASCII, so JSON character length equals UTF-8 bytes.
// Charge each bounded entry BEFORE retaining it; final stringify is consequently bounded.
function resultBudget(base: unknown) {
  let size = JSON.stringify(base).length;
  function add(entry: unknown) {
    size += JSON.stringify(entry).length + 1;
    if (size > PUBLICATION_HISTORY_LIMITS.resultBytes)
      fail("Publication history result exceeds 1 MiB");
  }
  add({});
  return { add };
}
// Advance only after the prior record settles: no eager queued RPC/crypto promises.
async function inOrder<T>(entries: readonly T[], visit: (entry: T) => Promise<void>) {
  const iterator = entries.values();
  async function next(): Promise<void> {
    const item = iterator.next();
    if (item.done) return;
    await visit(item.value);
    return next();
  }
  return next();
}
async function begin(
  scope: PublicationHistoryScope,
  client: PublicationHistoryClient,
  options: PublicationHistoryOptions,
) {
  const check = () => options.signal?.throwIfAborted();
  check();
  const chain = quantity.parse(await client.request({ method: "eth_chainId" }, { retryCount: 0 }));
  check();
  if (chain !== BigInt(scope.chainId)) fail("Publication history RPC chain mismatch");
  const headers = new Map<bigint, Header>();
  async function fetchHeader(height: bigint) {
    check();
    const header = blockSchema.parse(await client.getBlock({ blockNumber: height }));
    check();
    if (header.number !== height || header.number > UINT256_MAX)
      fail("Publication history header does not match its requested height");
    return header;
  }
  const anchor = await fetchHeader(BigInt(scope.toBlock));
  headers.set(anchor.number, anchor);
  const receipts = new Map<string, { receipt: Receipt; block: Header; transactionIndex: number }>();
  let receiptDataBytes = 0;
  async function source(ref: PublicationReference) {
    check();
    const prior = receipts.get(ref.transactionHash);
    if (prior) return prior;
    if (receipts.size >= PUBLICATION_HISTORY_LIMITS.receipts)
      fail("Publication history exceeds eight distinct receipts");
    const raw = await client.getTransactionReceipt({ hash: ref.transactionHash });
    check();
    const parsed = parsePublicationReceipt(raw);
    const transactionIndex = z
      .number()
      .int()
      .nonnegative()
      .max(Number.MAX_SAFE_INTEGER)
      .parse(raw.transactionIndex);
    if (
      parsed.receipt.transactionHash !== ref.transactionHash ||
      parsed.receipt.blockNumber > UINT256_MAX
    )
      fail("Publication history receipt does not match its requested transaction");
    receiptDataBytes += parsed.dataBytes;
    if (receiptDataBytes > PUBLICATION_HISTORY_LIMITS.receiptDataBytes)
      fail("Publication history receipts exceed 3 MiB");
    let header = headers.get(parsed.receipt.blockNumber);
    if (!header) {
      header = await fetchHeader(parsed.receipt.blockNumber);
      headers.set(header.number, header);
    }
    check();
    const receiptContext = parsePublicationContext({
      reference: ref,
      receipt: parsed.receipt,
      block: header,
    });
    const value = {
      receipt: receiptContext.receipt,
      block: receiptContext.block,
      transactionIndex,
    };
    receipts.set(ref.transactionHash, value);
    return value;
  }
  async function logs(
    topic: typeof proposalTopic,
    publisher: PublicationReference["publisher"],
    selectedHash?: typeof proposalTopic,
  ) {
    check();
    const topics: Hex[] = [topic, `0x${scope.safe.slice(2).toLowerCase().padStart(64, "0")}`];
    if (selectedHash) topics.push(selectedHash);
    const raw = await client.request(
      {
        method: "eth_getLogs",
        params: [
          {
            address: publisher,
            fromBlock: toHex(BigInt(scope.fromBlock)),
            toBlock: toHex(BigInt(scope.toBlock)),
            topics,
          },
        ],
      },
      { retryCount: 0 },
    );
    check();
    if (!Array.isArray(raw) || raw.length > PUBLICATION_HISTORY_LIMITS.logs)
      fail("Publication history exceeds 32 matching logs");
    const seen = new Set<string>();
    const parsed: HistoryLog[] = [];
    for (const entry of raw) {
      check();
      const log = rawLogSchema.parse(entry);
      const identity = `${log.transactionHash}:${log.logIndex}`;
      if (
        log.address !== publisher ||
        log.topics[0] !== topic ||
        log.topics[1] !== topics[1] ||
        (selectedHash && log.topics[2] !== selectedHash) ||
        log.blockNumber < BigInt(scope.fromBlock) ||
        log.blockNumber > BigInt(scope.toBlock) ||
        seen.has(identity)
      )
        fail("Publication history log is outside its requested scope or duplicated");
      seen.add(identity);
      parsed.push(log);
    }
    parsed.sort(compare);
    for (let position = 1; position < parsed.length; position++) {
      const prior = parsed[position - 1];
      const current = parsed[position];
      if (
        prior &&
        current &&
        prior.blockNumber === current.blockNumber &&
        (current.logIndex <= prior.logIndex ||
          (current.transactionIndex === prior.transactionIndex &&
            current.transactionHash !== prior.transactionHash))
      )
        fail("Publication history has conflicting block log ordering");
    }
    return parsed;
  }
  async function context(log: HistoryLog) {
    const ref = reference(scope, log);
    const value = await source(ref);
    check();
    const selected = value.receipt.logs.find((entry) => entry.logIndex === log.logIndex);
    if (
      !selected ||
      selected.address !== log.address ||
      selected.blockNumber !== log.blockNumber ||
      selected.blockHash !== log.blockHash ||
      selected.transactionHash !== log.transactionHash ||
      value.transactionIndex !== log.transactionIndex ||
      selected.data !== log.data ||
      selected.topics.length !== log.topics.length ||
      selected.topics.some((topic, position) => topic !== log.topics[position])
    )
      fail("Publication history scanned log does not match its receipt");
    return { reference: ref, receipt: value.receipt, block: value.block };
  }
  async function yieldRecord() {
    check();
    if (options.yield) {
      await options.yield();
      check();
    }
  }
  async function finish() {
    await inOrder([...headers], async ([height, original]) => {
      check();
      const fresh = await fetchHeader(height);
      if (fresh.hash !== original.hash)
        fail("Publication history block changed; rescan without submitting anything");
    });
    check();
  }
  const base: PageBase = {
    scope,
    coverage: {
      status: "rpc-reported-range",
      anchor: { blockNumber: anchor.number.toString(), blockHash: anchor.hash },
      nextFromBlock: anchor.number === UINT256_MAX ? null : (anchor.number + 1n).toString(),
    },
    publisherStatus: "unattested",
    currentStateStatus: "unverified",
    rejected: [],
    duplicates: { exact: 0, alternate: 0 },
  };
  return { base, logs, context, source, finish, check, yieldRecord };
}

/**
 * One explicit bounded page. RPC-reported history is neither finality nor current authority.
 * A single busy/spammed block can exceed limits; exact-reference import remains separate.
 */
export async function scanPublishedProposals(
  input: unknown,
  client: PublicationHistoryClient,
  options: PublicationHistoryOptions = {},
): Promise<PublishedProposalsPage> {
  const scope = publicationHistoryScopeSchema.parse(input);
  const page = await begin(scope, client, options);
  const result: PublishedProposalsPage = { ...page.base, publications: [] };
  const budget = resultBudget(result);
  const seen = new Set<string>();
  await inOrder(await page.logs(proposalTopic, scope.proposalPublisher), async (log) => {
    const context = await page.context(log);
    page.check();
    let publication: ProposalPublication;
    try {
      publication = recoverProposalPublication(context);
    } catch {
      page.check();
      const rejected: Rejected = { reference: context.reference, code: "invalid_proposal" };
      budget.add(rejected);
      result.rejected.push(rejected);
      await page.yieldRecord();
      return;
    }
    if (publication.proposal.safe !== scope.safe)
      fail("Recovered proposal does not match the requested Safe");
    if (seen.has(publication.proposal.safeTxHash)) result.duplicates.exact++;
    else {
      budget.add(publication);
      result.publications.push(publication);
      seen.add(publication.proposal.safeTxHash);
    }
    await page.yieldRecord();
  });
  await page.finish();
  return result;
}

/**
 * Select a full proposal explicitly; discover EOA records without inventing owner authority.
 * A single busy/spammed block can exceed limits; exact-reference import remains separate.
 */
export async function scanPublishedEoaSignatures(
  input: unknown,
  client: PublicationHistoryClient,
  options: PublicationHistoryOptions = {},
): Promise<PublishedEoaSignaturesPage> {
  const parsed = z
    .strictObject({
      scope: publicationHistoryScopeSchema,
      proposalReference: publicationReferenceSchema,
    })
    .parse(input);
  const { scope, proposalReference } = parsed;
  if (
    proposalReference.chainId !== scope.chainId ||
    proposalReference.publisher !== scope.proposalPublisher
  )
    fail("Selected proposal reference does not match the history scope");
  const page = await begin(scope, client, options);
  const original = await page.source(proposalReference);
  page.check();
  const publication = recoverProposalPublication({ reference: proposalReference, ...original });
  if (publication.proposal.safe !== scope.safe)
    fail("Selected proposal does not match the requested Safe");
  const result: PublishedEoaSignaturesPage = {
    ...page.base,
    proposal: publication.proposal,
    proposalPublication: { reference: publication.reference, inclusion: publication.inclusion },
    approvals: [],
  };
  const budget = resultBudget(result);
  const owners = new Map<string, ApprovalPublication>();
  await inOrder(
    await page.logs(approvalTopic, scope.approvalPublisher, publication.proposal.safeTxHash),
    async (log) => {
      const context = await page.context(log);
      page.check();
      // The existing single-record codec emits bounded JSON evidence. Refuse its resource
      // limit outside the semantic-invalid catch; resource exhaustion is an atomic page failure.
      let evidenceBytes = JSON.stringify({
        reference: context.reference,
        receipt: {
          ...context.receipt,
          blockNumber: context.receipt.blockNumber.toString(),
          logs: [],
        },
        block: { hash: context.block.hash, number: context.block.number.toString() },
      }).length;
      for (const entry of context.receipt.logs) {
        evidenceBytes +=
          JSON.stringify({ ...entry, blockNumber: entry.blockNumber.toString() }).length + 1;
        if (evidenceBytes > PUBLICATION_HISTORY_LIMITS.resultBytes)
          fail("Publication history selected receipt evidence exceeds 1 MiB");
      }
      let approval: ApprovalPublication;
      try {
        const recovered = await recoverEoaSignaturePublication(
          { proposal: publication.proposal, ...context },
          options,
        );
        page.check();
        approval = {
          owner: recovered.owner,
          signature: recovered.signature,
          reference: recovered.reference,
          inclusion: recovered.inclusion,
          status: recovered.status,
        };
      } catch {
        page.check();
        const rejected: Rejected = { reference: context.reference, code: "invalid_signature" };
        budget.add(rejected);
        result.rejected.push(rejected);
        await page.yieldRecord();
        return;
      }
      const prior = owners.get(approval.owner);
      if (prior) {
        if (prior.signature === approval.signature) result.duplicates.exact++;
        else result.duplicates.alternate++;
      } else {
        budget.add(approval);
        result.approvals.push(approval);
        owners.set(approval.owner, approval);
      }
      await page.yieldRecord();
    },
  );
  if (result.approvals.length) {
    const references = approvalReferencesSchema.parse({
      proposal: proposalReference,
      approvals: result.approvals.map((entry) => entry.reference),
    });
    budget.add({ references });
    result.references = references;
  }
  await page.finish();
  return result;
}
