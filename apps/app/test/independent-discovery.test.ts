import { afterEach, describe, expect, it, vi } from "vitest";
import {
  hash,
  owner,
  scope,
  proposal,
  alternate,
  signature,
  createRecoveryHistoryFixture,
} from "./recovery-history-fixture.js";
import {
  readRecoveryHistory,
  parseRecoveryLink,
  matchesRecoveryLink,
  MAX_RECOVERY_LINK_LENGTH,
} from "../recovery/history.js";
import { buildRoute, safeRoute } from "../src/account-routes.js";
import { createRecoveryHandoff, recoverOffline } from "../recovery/input.js";
import { recoveryRpcClient } from "../recovery/rpc.js";

const transactionPath = buildRoute(
  safeRoute(proposal, "transactions", "pending", proposal.safeTxHash),
);

describe("independent recovery transaction links", () => {
  it("extracts only the shared route identity without contacting its origin", () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const expected = {
      chainId: proposal.chainId,
      safe: proposal.safe,
      safeTxHash: proposal.safeTxHash,
    };
    for (const input of [
      transactionPath,
      `https://app.safu.biz${transactionPath}`,
      `https://untrusted.example:8443${transactionPath}`,
      `http://127.0.0.1:4173${transactionPath}`,
      `http://[::1]:4173${transactionPath}`,
      ` ${transactionPath} `,
      `${transactionPath}#main`,
      buildRoute(
        safeRoute(proposal, "transactions", "pending", proposal.safeTxHash, owner.address),
      ),
    ])
      expect(parseRecoveryLink(input)).toEqual(expected);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    `http://untrusted.example${transactionPath}`,
    `javascript:alert(1)`,
    `file://${transactionPath}`,
    `https://user:private-marker@app.safu.biz${transactionPath}`,
    `https://app.safu.biz${transactionPath}?key=private-marker`,
    `${transactionPath}?`,
    `https://app.safu.biz/unused/..${transactionPath}`,
    `https://app.safu.biz/unused/%2e%2e${transactionPath}`,
    `https://app.safu.biz/unused\\..${transactionPath}`,
    transactionPath.replace("/safes/", "/%73afes/"),
    transactionPath.replace("/31337/", "/031337/"),
    `${transactionPath}#approval-not-an-address`,
    `${transactionPath}#main#main`,
    `${transactionPath}/extra`,
    `//untrusted.example${transactionPath}`,
    buildRoute(safeRoute(proposal, "transactions")),
    `/safes/31337/${scope.safe}/transactions/history/incoming/${hash(50)}/log/0`,
    " ".repeat(MAX_RECOVERY_LINK_LENGTH) + transactionPath,
  ])("refuses ambiguous or non-transaction link %s without reflecting its contents", (input) => {
    expect(() => parseRecoveryLink(input)).toThrow(
      "Use a Safu transaction path or HTTPS (loopback HTTP) link without credentials or query parameters.",
    );
  });

  it("requires the exact chain, Safe and hash rather than a matching nonce", () => {
    const target = parseRecoveryLink(transactionPath);
    expect(matchesRecoveryLink(target, proposal)).toBe(true);
    expect(matchesRecoveryLink(target, alternate)).toBe(false);
    expect(matchesRecoveryLink({ ...target, chainId: target.chainId + 1 }, proposal)).toBe(false);
    expect(matchesRecoveryLink({ ...target, safe: owner.address }, proposal)).toBe(false);
    expect(matchesRecoveryLink(undefined, alternate)).toBe(true);
  });
});
const signal = () => new AbortController().signal;
function fixture(options: { abort?: AbortController; reorg?: boolean; wrongChain?: boolean } = {}) {
  const data = createRecoveryHistoryFixture(options);
  const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
    return new Response(JSON.stringify(data.respond(String(init?.body))));
  });
  vi.stubGlobal("fetch", fetch);
  return {
    fetch,
    replace: data.replace,
  };
}
afterEach(() => vi.unstubAllGlobals());

describe("independent bounded publication discovery", () => {
  it("recovers competing proposals and a later signature range into an offline handoff", async () => {
    const { fetch } = fixture();
    const page = await readRecoveryHistory(scope, "https://rpc.example", signal());
    if (!("publications" in page)) throw new Error("Expected proposal page");
    expect(page.publications.map((entry) => entry.proposal.safeTxHash)).toEqual([
      proposal.safeTxHash,
      alternate.safeTxHash,
    ]);
    expect(page.publisherStatus).toBe("unattested");
    expect(page.currentStateStatus).toBe("unverified");
    expect(page.coverage.status).toBe("rpc-reported-range");
    const selected = page.publications[0];
    if (!selected) throw new Error("Missing proposal");
    const approvals = await readRecoveryHistory(
      { ...scope, fromBlock: "30", toBlock: "39" },
      "https://rpc.example",
      signal(),
      selected,
    );
    if (!("approvals" in approvals)) throw new Error("Expected signature page");
    expect(approvals.approvals).toHaveLength(1);
    expect(approvals.approvals[0]?.owner).toBe(owner.address);
    const callsBeforeOffline = fetch.mock.calls.length;
    const result = await recoverOffline(
      JSON.stringify(createRecoveryHandoff(approvals.proposal, approvals.approvals)),
      signal(),
    );
    expect(result.proposal).toEqual(proposal);
    expect(result.approvals).toEqual([{ owner: owner.address, signature }]);
    expect(fetch).toHaveBeenCalledTimes(callsBeforeOffline);
  });

  it("refuses a changed selected proposal even when its replacement is canonical", async () => {
    const rpc = fixture();
    const page = await readRecoveryHistory(scope, "https://rpc.example", signal());
    if (!("publications" in page) || !page.publications[0]) throw new Error("Missing selection");
    rpc.replace();
    await expect(
      readRecoveryHistory(
        { ...scope, fromBlock: "30", toBlock: "39" },
        "https://rpc.example/private-marker",
        signal(),
        page.publications[0],
      ),
    ).rejects.toThrow("No successful page or coverage");
  });

  it("rejects an invalid range before network and wrong-chain, reorg and abort atomically", async () => {
    const invalid = fixture();
    await expect(
      readRecoveryHistory({ ...scope, toBlock: "30" }, "https://rpc.example", signal()),
    ).rejects.toThrow();
    expect(invalid.fetch).not.toHaveBeenCalled();
    const wrong = fixture({ wrongChain: true });
    await expect(readRecoveryHistory(scope, "https://rpc.example", signal())).rejects.toThrow();
    expect(wrong.fetch).toHaveBeenCalledTimes(1);
    fixture({ reorg: true });
    await expect(readRecoveryHistory(scope, "https://rpc.example", signal())).rejects.toThrow();
    const controller = new AbortController();
    const aborted = fixture({ abort: controller });
    await expect(
      readRecoveryHistory(scope, "https://rpc.example", controller.signal),
    ).rejects.toThrow();
    expect(aborted.fetch).toHaveBeenCalledTimes(3);
  });

  it("keeps history methods separate and caps an explicit page at 28 calls", async () => {
    const { fetch } = fixture();
    const history = recoveryRpcClient("https://rpc.example", signal(), "history");
    await expect(
      history.request({ method: "eth_call", params: [{ to: scope.safe }, "latest"] }),
    ).rejects.toThrow();
    const snapshot = recoveryRpcClient("https://rpc.example", signal());
    await expect(snapshot.request({ method: "eth_getLogs", params: [{}] })).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
    await Promise.all(Array.from({ length: 28 }, () => history.request({ method: "eth_chainId" })));
    await expect(history.request({ method: "eth_chainId" })).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(28);
  });
});
