import { proposalSchema, safeStateSchema } from "@safu/core";
import { z } from "zod";

export const PUBLICATION_SUBMISSION_KEY = "safu.publication-submission.v1";
const MAX_BYTES = 8192;
const identity = {
  schemaVersion: z.literal("safu.publication-submission.v1"),
  kind: z.enum(["proposal", "approval"]),
  chainId: proposalSchema.shape.chainId,
  safe: safeStateSchema.shape.safe,
  safeTxHash: proposalSchema.shape.safeTxHash,
  calldataHash: proposalSchema.shape.safeTxHash,
  payer: safeStateSchema.shape.safe,
  publisher: safeStateSchema.shape.safe,
};
export const publicationSubmissionSchema = z.discriminatedUnion("status", [
  z.strictObject({ ...identity, status: z.literal("wallet-pending") }),
  z.strictObject({
    ...identity,
    status: z.literal("submitted"),
    transactionHash: proposalSchema.shape.safeTxHash,
  }),
]);
export type PublicationSubmission = z.infer<typeof publicationSubmissionSchema>;
export interface PublicationJournal {
  read(): PublicationSubmission | undefined;
  write(record: PublicationSubmission | undefined): void;
}

/** A separate tab-local recovery hint; records are never publication or Safe authority. */
export function createPublicationJournal(
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">,
): PublicationJournal {
  const currentStorage = () => storage ?? window.sessionStorage;
  return {
    read() {
      try {
        const text = currentStorage().getItem(PUBLICATION_SUBMISSION_KEY);
        if (text === null) return undefined;
        if (new TextEncoder().encode(text).byteLength > MAX_BYTES) throw new Error();
        const value: unknown = JSON.parse(text);
        return publicationSubmissionSchema.parse(value);
      } catch {
        throw new Error(
          "The previous publication attempt could not be read. Check your wallet before publishing again.",
        );
      }
    },
    write(record) {
      try {
        if (record === undefined) currentStorage().removeItem(PUBLICATION_SUBMISSION_KEY);
        else {
          const text = JSON.stringify(publicationSubmissionSchema.parse(record));
          if (new TextEncoder().encode(text).byteLength > MAX_BYTES) throw new Error();
          currentStorage().setItem(PUBLICATION_SUBMISSION_KEY, text);
        }
      } catch {
        throw new Error(
          "The publication reference could not be saved in this tab. Check your wallet and keep any transaction hash before leaving.",
        );
      }
    },
  };
}
