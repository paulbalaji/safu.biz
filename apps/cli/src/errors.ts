import {
  BaseError,
  ContractFunctionRevertedError,
  ExecutionRevertedError,
  HttpRequestError,
  InsufficientFundsError,
  NonceTooHighError,
  NonceTooLowError,
  TimeoutError,
  TransactionReceiptNotFoundError,
  WaitForTransactionReceiptTimeoutError,
} from "viem";

const inspectSubmission = "Inspect any accepted transaction before retrying.";

/** Provider messages, including shortMessage, may contain credentials or terminal escapes. */
export function publicErrorMessage(error: unknown): string {
  if (!(error instanceof BaseError))
    return error instanceof Error ? error.message : "Unknown failure";

  let current: unknown = error;
  let message = "RPC request failed.";
  // Do not use BaseError.walk: cause chains may cycle or exceed a useful depth.
  for (let depth = 0; depth < 8 && current instanceof BaseError; depth += 1) {
    if (current instanceof TimeoutError || current instanceof WaitForTransactionReceiptTimeoutError)
      return `RPC request timed out. ${inspectSubmission}`;
    if (current instanceof TransactionReceiptNotFoundError)
      return `Transaction receipt is unavailable. ${inspectSubmission}`;
    if (
      current instanceof ContractFunctionRevertedError ||
      current instanceof ExecutionRevertedError
    )
      return `Contract call reverted. ${inspectSubmission}`;
    if (current instanceof InsufficientFundsError)
      return `Transaction payer has insufficient funds. ${inspectSubmission}`;
    if (current instanceof NonceTooLowError || current instanceof NonceTooHighError)
      return `Transaction payer nonce is unavailable or out of date. ${inspectSubmission}`;
    if (current instanceof HttpRequestError) {
      if (current.status === 401 || current.status === 403)
        return `RPC authentication failed. Check the RPC credentials. ${inspectSubmission}`;
      if (current.status === 429)
        return `RPC rate limit reached. Wait before making another request. ${inspectSubmission}`;
      message = "RPC HTTP request failed. Check the RPC configuration.";
    }
    current = current.cause;
  }
  return `${message} ${inspectSubmission}`;
}
