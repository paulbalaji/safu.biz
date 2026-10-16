/** One sequential recovery operation; event-loop turns are lazy and released in finally. */
export function createOperationYield(signal: AbortSignal, supplied?: () => Promise<void>) {
  let channel: MessageChannel | undefined;
  let clearPendingTurn: (() => void) | undefined;
  const yieldNext =
    supplied ??
    (() =>
      new Promise<void>((finish, fail) => {
        const current = (channel ??= new MessageChannel());
        const clear = () => {
          current.port1.onmessage = null;
          signal.removeEventListener("abort", stop);
          clearPendingTurn = undefined;
        };
        const stop = () => {
          clear();
          fail(signal.reason);
        };
        clearPendingTurn = clear;
        current.port1.onmessage = () => {
          clear();
          finish();
        };
        signal.addEventListener("abort", stop, { once: true });
        if (signal.aborted) stop();
        else current.port2.postMessage(null);
      }));
  return {
    async next() {
      signal.throwIfAborted();
      await yieldNext();
      signal.throwIfAborted();
    },
    close() {
      clearPendingTurn?.();
      channel?.port1.close();
      channel?.port2.close();
    },
  };
}
