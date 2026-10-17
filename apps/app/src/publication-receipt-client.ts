import { api, AppError } from "./api.js";

export const PUBLICATION_RECEIPT_POLL_MS = 5000;
export const PUBLICATION_RECEIPT_DEADLINE_MS = 5 * 60_000;
interface ReceiptReadOptions {
  budget: { remaining: number };
  wait?: (signal: AbortSignal, milliseconds: number) => Promise<void>;
}
const transient = new Set([
  "busy",
  "rate_limited",
  "source_unavailable",
  "interrupted",
  "rpc_timeout",
  "network_unavailable",
]);
function wait(signal: AbortSignal, milliseconds: number) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const abort = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, milliseconds);
    signal.addEventListener("abort", abort, { once: true });
  });
}

/** Read one accepted hash with a shared finite budget. Never submit or replace a transaction. */
export async function readPublicationReceipt(
  input: Parameters<typeof api.publicationReceipt>[0],
  signal: AbortSignal,
  options: ReceiptReadOptions,
): Promise<Awaited<ReturnType<typeof api.publicationReceipt>>> {
  signal.throwIfAborted();
  if (
    !Number.isSafeInteger(options.budget.remaining) ||
    options.budget.remaining < 0 ||
    options.budget.remaining > 30
  )
    throw new AppError(
      "Publication receipt checking has an invalid attempt budget.",
      "publication_receipt_budget_exhausted",
    );
  const controller = new AbortController();
  const abort = () =>
    controller.abort(
      new AppError("Publication receipt checking paused.", "publication_receipt_cancelled"),
    );
  signal.addEventListener("abort", abort, { once: true });
  if (signal.aborted) abort();
  let interrupt: (() => void) | undefined;
  const interrupted = new Promise<never>((_, reject) => {
    interrupt = () => reject(controller.signal.reason);
    controller.signal.addEventListener("abort", interrupt, { once: true });
  });
  const deadline = setTimeout(
    () =>
      controller.abort(
        new AppError(
          "Publication receipt checking timed out. Keep the accepted hash; nothing was resubmitted.",
          "publication_receipt_timeout",
        ),
      ),
    PUBLICATION_RECEIPT_DEADLINE_MS,
  );
  const pause = options.wait ?? wait;
  function available() {
    if (options.budget.remaining <= 0)
      throw new AppError(
        "Publication receipt checking paused after its finite attempt budget. Keep the accepted hash and check again.",
        "publication_receipt_budget_exhausted",
      );
  }
  async function retry(): Promise<Awaited<ReturnType<typeof api.publicationReceipt>>> {
    controller.signal.throwIfAborted();
    available();
    await pause(controller.signal, PUBLICATION_RECEIPT_POLL_MS);
    controller.signal.throwIfAborted();
    return next();
  }
  async function next(): Promise<Awaited<ReturnType<typeof api.publicationReceipt>>> {
    controller.signal.throwIfAborted();
    available();
    options.budget.remaining--;
    let receipt;
    try {
      receipt = await api.publicationReceipt(input, controller.signal);
    } catch (error) {
      controller.signal.throwIfAborted();
      if (!(error instanceof AppError) || !transient.has(error.code ?? "")) throw error;
      return retry();
    }
    controller.signal.throwIfAborted();
    if (receipt.status === "pending" || receipt.status === "included-not-confirmed") {
      return retry();
    }
    return receipt;
  }
  try {
    controller.signal.throwIfAborted();
    const result = await Promise.race([next(), interrupted]);
    controller.signal.throwIfAborted();
    return result;
  } finally {
    clearTimeout(deadline);
    signal.removeEventListener("abort", abort);
    if (interrupt) controller.signal.removeEventListener("abort", interrupt);
    controller.abort();
  }
}
