import {
  safeTransferActivityPageSchema,
  safeTransferActivityQuerySchema,
  type SafeTransferActivityPage,
  type SafeTransferActivityQuery,
} from "@safu/core/safe-transfer-activity";

export type IncomingTransferLoader = (
  query: SafeTransferActivityQuery,
  signal: AbortSignal,
) => Promise<SafeTransferActivityPage>;

export class IncomingTransferReadError extends Error {
  constructor() {
    super("Recent incoming transfers are unavailable.");
    this.name = "IncomingTransferReadError";
  }
}

/** One active selected-History observation. Scope changes and hiding fence late responses. */
export class IncomingTransferController {
  private generation = 0;
  private active: AbortController | undefined;

  cancel() {
    this.generation += 1;
    this.active?.abort();
    this.active = undefined;
  }

  async read(
    input: unknown,
    loader: IncomingTransferLoader,
    parent?: AbortSignal,
  ): Promise<SafeTransferActivityPage | undefined> {
    const query = safeTransferActivityQuerySchema.parse(input);
    this.cancel();
    if (parent?.aborted) return;
    const generation = this.generation;
    const operation = new AbortController();
    this.active = operation;
    const deadline = AbortSignal.timeout(30_000);
    const signal = AbortSignal.any([
      operation.signal,
      deadline,
      ...(parent === undefined ? [] : [parent]),
    ]);
    try {
      const page = safeTransferActivityPageSchema.parse(await loader(query, signal));
      if (
        operation.signal.aborted ||
        parent?.aborted ||
        generation !== this.generation ||
        this.active !== operation
      )
        return;
      if (deadline.aborted) throw new IncomingTransferReadError();
      if (page.chainId !== query.chainId || page.safe !== query.safe)
        throw new IncomingTransferReadError();
      return page;
    } catch {
      if (
        operation.signal.aborted ||
        parent?.aborted ||
        generation !== this.generation ||
        this.active !== operation
      )
        return;
      throw new IncomingTransferReadError();
    } finally {
      if (this.active === operation) this.active = undefined;
    }
  }
}
