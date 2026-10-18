import type { Address, Hex } from "viem";
import { getAddress, isAddress } from "viem";
import type { Contact } from "./contacts.js";
import type { HistoryRecord } from "./history-feed.js";

export const HISTORY_FILTER_QUERY_MAX_BYTES = 256;
export const HISTORY_FILTER_QUERY_MAX_CHARACTERS = 80;
const MAX_UINT256 = (1n << 256n) - 1n;

export interface HistoryFilter {
  kind?: "multisig" | "incoming";
  query?: string;
}

export function normalizeHistoryFilter(
  input: HistoryFilter | undefined,
): HistoryFilter | undefined {
  const query = input?.query?.trim();
  if (query) {
    if (
      [...query].length > HISTORY_FILTER_QUERY_MAX_CHARACTERS ||
      new TextEncoder().encode(query).byteLength > HISTORY_FILTER_QUERY_MAX_BYTES ||
      [...query].some((character) => {
        const code = character.charCodeAt(0);
        return (
          code < 32 ||
          (code >= 127 && code <= 159) ||
          (character.length === 1 && code >= 0xd800 && code <= 0xdfff)
        );
      })
    )
      throw new Error("History search is invalid or too long.");
  }
  const kind = input?.kind;
  if (kind !== undefined && kind !== "multisig" && kind !== "incoming")
    throw new Error("Unknown History record type.");
  return kind || query ? { ...(kind ? { kind } : {}), ...(query ? { query } : {}) } : undefined;
}

export function buildHistoryFilterQuery(input: HistoryFilter | undefined): string {
  const filter = normalizeHistoryFilter(input);
  if (!filter) return "";
  return `?${[
    ...(filter.kind ? [`type=${filter.kind === "incoming" ? "received" : "multisig"}`] : []),
    ...(filter.query ? [`q=${encodeURIComponent(filter.query)}`] : []),
  ].join("&")}`;
}

export function parseHistoryFilterQuery(input: string): HistoryFilter | undefined {
  if (!input.startsWith("?") || input.length > HISTORY_FILTER_QUERY_MAX_BYTES * 3 + 32)
    throw new Error("Invalid History filter query.");
  const fields = input.slice(1).split("&");
  if (fields.length < 1 || fields.length > 2 || fields.some((field) => !field))
    throw new Error("Invalid History filter query.");
  let kind: HistoryFilter["kind"];
  let query: string | undefined;
  for (const field of fields) {
    const separator = field.indexOf("=");
    if (separator <= 0 || field.indexOf("=", separator + 1) !== -1)
      throw new Error("Invalid History filter query.");
    const name = field.slice(0, separator);
    const value = field.slice(separator + 1);
    if (name === "type" && kind === undefined) {
      kind = value === "multisig" ? "multisig" : value === "received" ? "incoming" : undefined;
      if (!kind) throw new Error("Invalid History record type.");
    } else if (name === "q" && query === undefined) {
      try {
        query = decodeURIComponent(value);
      } catch {
        throw new Error("Invalid History search encoding.");
      }
      if (!query) throw new Error("History search cannot be empty.");
    } else throw new Error("Unknown or repeated History filter field.");
  }
  const filter = normalizeHistoryFilter({
    ...(kind ? { kind } : {}),
    ...(query ? { query } : {}),
  });
  if (buildHistoryFilterQuery(filter) !== input)
    throw new Error("History filter query is not canonical.");
  return filter;
}

type ExactHistoryQuery =
  | { kind: "nonce"; nonce: string }
  | { kind: "hash"; hash: Hex }
  | { kind: "addresses"; addresses: ReadonlySet<Address> }
  | { kind: "unsupported" };

function exactQuery(
  query: string | undefined,
  contacts: readonly Contact[],
): ExactHistoryQuery | undefined {
  if (!query) return undefined;
  const nonce = /^#(0|[1-9][0-9]*)$/.exec(query)?.[1];
  if (nonce !== undefined && BigInt(nonce) <= MAX_UINT256) return { kind: "nonce", nonce };
  if (/^0x[0-9a-fA-F]{64}$/.test(query)) return { kind: "hash", hash: query.toLowerCase() as Hex };
  if (isAddress(query, { strict: false })) {
    try {
      return { kind: "addresses", addresses: new Set([getAddress(query)]) };
    } catch {
      return { kind: "unsupported" };
    }
  }
  const addresses = new Set(
    contacts
      .filter((contact) => contact.name.toLowerCase() === query.toLowerCase())
      .map((contact) => contact.address),
  );
  return addresses.size ? { kind: "addresses", addresses } : { kind: "unsupported" };
}

function recordAddresses(record: HistoryRecord): readonly Address[] {
  if (record.kind === "multisig") return [record.row.proposal.transaction.to];
  return [
    record.transfer.from,
    record.transfer.to,
    ...(record.transfer.token ? [record.transfer.token.address] : []),
  ];
}

/** Filters accepted observations only. It never infers a source identity or changes source reads. */
export function filterHistoryRecords(
  records: readonly HistoryRecord[],
  input: HistoryFilter | undefined,
  contacts: readonly Contact[],
): HistoryRecord[] {
  const filter = normalizeHistoryFilter(input);
  const query = exactQuery(filter?.query, contacts);
  return records.filter((record) => {
    if (filter?.kind && record.kind !== filter.kind) return false;
    if (!query) return true;
    if (query.kind === "unsupported") return false;
    if (query.kind === "nonce")
      return record.kind === "multisig" && record.row.proposal.transaction.nonce === query.nonce;
    const hash =
      record.kind === "multisig" ? record.row.proposal.safeTxHash : record.transfer.transactionHash;
    if (query.kind === "hash") return hash.toLowerCase() === query.hash;
    return recordAddresses(record).some((address) => query.addresses.has(address));
  });
}
