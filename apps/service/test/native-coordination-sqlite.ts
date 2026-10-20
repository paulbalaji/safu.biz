import { DatabaseSync } from "node:sqlite";
import { createProposal, type SafeProposal, type SafeTransaction } from "@safu/core";
import { privateKeyToAccount } from "viem/accounts";
import { zeroAddress } from "viem";
import type { NativeCoordinationDatabase } from "../src/native-coordination-store.js";

export const coordinationOwners = ["01", "02", "03"].map((value) =>
  privateKeyToAccount(`0x${value.repeat(32)}`),
);
export const coordinationSafe = "0x1111111111111111111111111111111111111111";
export const coordinationTarget = "0x2222222222222222222222222222222222222222";
export function coordinationProposal(
  patch: Partial<SafeTransaction> = {},
  safe: string = coordinationSafe,
) {
  return createProposal({
    chainId: 31337,
    safe,
    transaction: {
      to: coordinationTarget,
      value: "9007199254740993",
      data: "0x12345678",
      operation: 0,
      safeTxGas: "3",
      baseGas: "4",
      gasPrice: "5",
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
      nonce: "7",
      ...patch,
    },
  });
}
export function coordinationInspection(subject: SafeProposal, nonce = "7") {
  return {
    chainId: subject.chainId,
    safe: subject.safe,
    contractHash: subject.safeTxHash,
    nonce,
    nonceMatches: subject.transaction.nonce === nonce,
    owners: coordinationOwners.map(({ address }) => address),
    threshold: 2,
    version: "1.5.0" as const,
    blockNumber: "123",
  };
}
export async function coordinationSubmission(subject = coordinationProposal(), ownerIndex = 0) {
  const owner = coordinationOwners[ownerIndex];
  if (!owner) throw new Error("Missing fixture owner");
  return {
    schemaVersion: "safu.native-submit.v1" as const,
    proposal: subject,
    confirmation: {
      owner: owner.address,
      signature: await owner.sign({ hash: subject.safeTxHash }),
    },
  };
}

/** Real SQLite only; no memory-map emulation of durability or rollback. */
export class CoordinationSqlite implements NativeCoordinationDatabase {
  readonly connection: DatabaseSync;
  statements = 0;
  returnedRows = 0;
  commits = 0;
  rollbacks = 0;
  afterStatement: ((query: string) => void) | undefined;
  constructor(file = ":memory:") {
    this.connection = new DatabaseSync(file);
  }
  readonly sql = {
    exec: (query: string, ...bindings: (string | number | null)[]) => {
      this.statements++;
      const rows = this.connection.prepare(query).all(...bindings);
      this.returnedRows += rows.length;
      this.afterStatement?.(query);
      return { toArray: () => rows };
    },
  };
  transactionSync<T>(action: () => T): T {
    this.connection.exec("BEGIN IMMEDIATE");
    try {
      const result = action();
      this.connection.exec("COMMIT");
      this.commits++;
      return result;
    } catch (cause) {
      this.connection.exec("ROLLBACK");
      this.rollbacks++;
      throw cause;
    }
  }
  close() {
    this.connection.close();
  }
}
