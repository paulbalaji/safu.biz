import { lstat, open, unlink } from "node:fs/promises";
import { setTimeout } from "node:timers/promises";
import {
  publicationHistoryScopeSchema,
  scanPublishedEoaSignatures,
  scanPublishedProposals,
} from "@safu/core/publication-history";
import { publicationReferenceSchema } from "@safu/core";
import { publicationClient } from "./publication-transport.js";

const MAX_OUTPUT_BYTES = 1024 * 1024;

export function publicationHistoryJson(input: unknown): string {
  const text = `${JSON.stringify(input, null, 2)}\n`;
  if (Buffer.byteLength(text, "utf8") > MAX_OUTPUT_BYTES)
    throw new Error("Publication scan output exceeds 1 MiB; select a smaller explicit range");
  return text;
}

async function savePage(filename: string, text: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const file = await open(filename, "wx", 0o600);
  let complete = false;
  try {
    signal.throwIfAborted();
    await file.writeFile(text, { signal });
    signal.throwIfAborted();
    await file.close();
    signal.throwIfAborted();
    complete = true;
  } finally {
    if (!complete) {
      try {
        await file.close();
      } finally {
        await unlink(filename);
      }
    }
  }
}

async function freshOutput(filename: string, signal: AbortSignal) {
  try {
    await lstat(filename);
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
    throw error;
  }
  throw new Error("Output file already exists; choose a new output path");
}

/** One finite read-only page. No key callback, wallet, broadcast or automatic continuation. */
export async function scanPublicationHistory(
  input: unknown,
  options: {
    rpcUrl: string;
    output: string;
    proposalReference?: unknown;
    signal: AbortSignal;
  },
): Promise<{ stdout: string; stderr: string }> {
  const scope = publicationHistoryScopeSchema.parse(input);
  const reference =
    options.proposalReference === undefined
      ? undefined
      : publicationReferenceSchema.parse(options.proposalReference);
  if (
    reference &&
    (reference.chainId !== scope.chainId || reference.publisher !== scope.proposalPublisher)
  )
    throw new Error("Selected proposal reference does not match the requested chain and publisher");
  options.signal.throwIfAborted();
  await freshOutput(options.output, options.signal);
  options.signal.throwIfAborted();
  const client = publicationClient(options.rpcUrl, options.signal);
  const scanOptions = {
    signal: options.signal,
    yield: () => setTimeout(0, undefined, { signal: options.signal }),
  };
  const page = reference
    ? await scanPublishedEoaSignatures({ scope, proposalReference: reference }, client, scanOptions)
    : await scanPublishedProposals(scope, client, scanOptions);
  options.signal.throwIfAborted();
  const selected = "approvals" in page;
  const output = selected ? page.references : page;
  const stdout = output === undefined ? "" : publicationHistoryJson(output);
  const stderr = `Publication scan: ${publicationHistoryJson({
    mode: selected ? "approvals" : "proposals",
    scope: page.scope,
    coverage: page.coverage,
    publisherStatus: page.publisherStatus,
    currentStateStatus: page.currentStateStatus,
    accepted: selected ? page.approvals.length : page.publications.length,
    rejected: page.rejected.length,
    duplicates: page.duplicates,
    outputWritten: output !== undefined,
    ...(selected && output === undefined
      ? { message: "No valid EOA approvals in this RPC-reported range; no manifest was written." }
      : {}),
  })}`;
  // Compute and bound both outputs before opening a destination. Errors retain no
  // apparent successful page/cursor, and an existing destination is never replaced.
  if (stdout) await savePage(options.output, stdout, options.signal);
  options.signal.throwIfAborted();
  return { stdout, stderr };
}
