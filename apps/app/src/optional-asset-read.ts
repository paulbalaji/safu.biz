/** Let a transient account selection settle before starting optional display reads. */
export const OPTIONAL_ASSET_QUIET_MS = 250;

export function waitForOptionalAssetRead(signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, OPTIONAL_ASSET_QUIET_MS);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
}
