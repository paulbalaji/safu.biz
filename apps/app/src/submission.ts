import { executionReferenceSchema } from "@safu/core";
import { z } from "zod";

export const SUBMISSION_KEY = "safu.submission.v1";
export const MAX_SUBMISSION_BYTES = 8192;
const version = z.literal("safu.submission.v1");
const reference = executionReferenceSchema.shape;
const submissionSchema = z.discriminatedUnion("status", [
  z.strictObject({
    schemaVersion: version,
    status: z.literal("wallet-pending"),
    chainId: reference.chainId,
    safe: reference.safe,
    safeTxHash: reference.transactionHash,
    sender: reference.safe,
  }),
  z.strictObject({
    schemaVersion: version,
    status: z.literal("submitted"),
    ...reference,
  }),
]);
export type SubmissionRecord = z.infer<typeof submissionSchema>;
export interface SubmissionLoadResult {
  record?: SubmissionRecord;
  warning?: string;
}
export interface SubmissionSaveResult {
  warning?: string;
}

function browserSessionStorage(): Storage {
  if (typeof window === "undefined") throw new Error("Session storage is unavailable");
  return window.sessionStorage;
}
const invalidWarning =
  "Saved submission details are invalid. Check your wallet before submitting again.";

/** A tab-local reference is a recovery hint, never transaction or authorization evidence. */
export function loadSubmission(storage?: Pick<Storage, "getItem">): SubmissionLoadResult {
  let text: string | null;
  try {
    text = (storage ?? browserSessionStorage()).getItem(SUBMISSION_KEY);
  } catch {
    return {
      warning:
        "The last submission could not be read in this tab. Check your wallet before submitting again.",
    };
  }
  if (text === null) return {};
  if (typeof text !== "string") return { warning: invalidWarning };
  if (
    text.length > MAX_SUBMISSION_BYTES ||
    new TextEncoder().encode(text).byteLength > MAX_SUBMISSION_BYTES
  )
    return {
      warning:
        "Saved submission details are too large to load. Check your wallet before submitting again.",
    };
  try {
    const input: unknown = JSON.parse(text);
    const parsed = submissionSchema.safeParse(input);
    return parsed.success ? { record: parsed.data } : { warning: invalidWarning };
  } catch {
    return { warning: invalidWarning };
  }
}

/** Call synchronously before the wallet request, then overwrite after receiving its hash. */
export function saveSubmission(
  record: SubmissionRecord | undefined,
  storage?: Pick<Storage, "setItem" | "removeItem">,
): SubmissionSaveResult {
  if (record === undefined) {
    try {
      (storage ?? browserSessionStorage()).removeItem(SUBMISSION_KEY);
      return {};
    } catch {
      return {
        warning:
          "Saved submission details could not be cleared. Check your wallet before submitting again.",
      };
    }
  }
  let text: string;
  let parsed: SubmissionRecord;
  try {
    parsed = submissionSchema.parse(record);
    text = JSON.stringify(parsed);
    if (new TextEncoder().encode(text).byteLength > MAX_SUBMISSION_BYTES)
      return {
        warning:
          "Submission details are too large to save. Keep this page open and check your wallet.",
      };
  } catch {
    return {
      warning:
        "Submission details were not saved because they are invalid. Check your wallet before submitting again.",
    };
  }
  try {
    (storage ?? browserSessionStorage()).setItem(SUBMISSION_KEY, text);
  } catch {
    return {
      warning:
        parsed.status === "submitted"
          ? "The transaction reference could not be saved in this tab. Copy the transaction hash before leaving this page."
          : "This wallet attempt could not be saved in this tab. Keep this page open and check your wallet before submitting again.",
    };
  }
  return {};
}
