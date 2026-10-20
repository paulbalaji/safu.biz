import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  PublicationControls,
  type PublicationControlsProps,
} from "../src/components/PublicationControls.js";
import { describe, expect, it, vi } from "vitest";
import { createProposal } from "@safu/core";
import { encodeProposalPublication } from "@safu/core";
import type { PublicationPlan, PublisherDeployment } from "@safu/core/publication-coordination";
import { keccak256, zeroAddress, type EIP1193Provider, type Hex } from "viem";
import { z } from "zod";
import {
  prepareBrowserPublication,
  submitBrowserPublication,
  type BrowserPublicationContext,
} from "../src/publication.js";
import type { PublicationSubmission } from "../src/publication-submission.js";
const payer = "0x1111111111111111111111111111111111111111";
const hash: Hex = `0x${"ab".repeat(32)}`;
const proposal = createProposal({
  chainId: 31337,
  safe: "0x2222222222222222222222222222222222222222",
  transaction: {
    to: payer,
    value: "123",
    data: "0x",
    operation: 0,
    safeTxGas: "0",
    baseGas: "0",
    gasPrice: "0",
    gasToken: zeroAddress,
    refundReceiver: zeroAddress,
    nonce: "4",
  },
});
const deployment: PublisherDeployment = {
  schemaVersion: "safu.publishers.v1",
  chainId: 31337,
  proposalPublisher: {
    address: "0x3333333333333333333333333333333333333333",
    runtimeHash: hash,
    deploymentBlock: "1",
    deploymentBlockHash: hash,
  },
  approvalPublisher: {
    address: "0x4444444444444444444444444444444444444444",
    runtimeHash: hash,
    deploymentBlock: "2",
    deploymentBlockHash: hash,
  },
  policy: { confirmations: 1, maxBlocksPerJob: 20 },
};
function fixture() {
  let current = true;
  let changeChainAt: number | undefined;
  let chain = "0x7a69";
  let account: string = payer;
  let attempt: PublicationSubmission | undefined;
  const order: string[] = [];
  const send = vi.fn(async (): Promise<unknown> => hash);
  const request = vi.fn();
  request.mockImplementation(async (input: unknown): Promise<unknown> => {
    const { method, params } = z
      .object({ method: z.string(), params: z.unknown().optional() })
      .parse(input);
    order.push(method);
    if (method === "eth_accounts") return [account];
    if (method === "eth_chainId") {
      if (order.filter((entry) => entry === "eth_chainId").length === changeChainAt) chain = "0x1";
      return chain;
    }
    if (method === "eth_sendTransaction") {
      expect(attempt?.status).toBe("wallet-pending");
      expect(attempt?.calldataHash).toBe(keccak256(encodeProposalPublication(proposal)));
      expect(params).toEqual([
        {
          from: payer,
          to: deployment.proposalPublisher.address,
          data: encodeProposalPublication(proposal),
          value: "0x0",
          gas: "0xc350",
          chainId: "0x7a69",
        },
      ]);
      return send();
    }
    throw new Error("Unexpected wallet method");
  });
  const provider: EIP1193Provider = { request, on: vi.fn(), removeListener: vi.fn() };
  const plan: PublicationPlan = {
    schemaVersion: "safu.publication-plan.v1",
    kind: "proposal",
    proposal,
    payer,
    deployment,
    to: deployment.proposalPublisher.address,
    data: encodeProposalPublication(proposal),
    value: "0",
    gasLimit: "50000",
    observation: { blockNumber: "5", blockHash: hash },
  };
  const prepare = vi.fn(async () => structuredClone(plan));
  const context: BrowserPublicationContext = {
    provider,
    wallet: { account: payer, chainId: 31337 },
    deployment,
    request: { kind: "proposal", proposal, payer },
    prepare,
    isCurrent: () => current,
  };
  const journal = {
    read: () => attempt,
    write: (record: PublicationSubmission | undefined) => {
      order.push(record?.status ?? "clear");
      attempt = record;
    },
  };
  return {
    context,
    plan,
    journal,
    prepare,
    send,
    order,
    request,
    attempt: () => attempt,
    changeChainOnRead(read: number) {
      changeChainAt = read;
    },
    setCurrent: () => {
      current = false;
    },
    setAccount: () => {
      account = deployment.approvalPublisher.address;
    },
  };
}
describe("browser publication", () => {
  it.each([2, 4])("refuses a torn payer network at chain read %s", async (read) => {
    const f = fixture();
    f.changeChainOnRead(read);
    await expect(prepareBrowserPublication(f.context)).rejects.toThrow(
      /network changed while checking/,
    );
    expect(f.prepare).toHaveBeenCalledTimes(read === 2 ? 0 : 1);
    expect(f.send).not.toHaveBeenCalled();
    expect(f.attempt()).toBeUndefined();
    expect(f.order).toEqual(
      Array.from({ length: read / 2 }, () => ["eth_chainId", "eth_accounts", "eth_chainId"]).flat(),
    );
  });

  it("refuses a torn final payer observation before writing a journal or sending", async () => {
    const f = fixture();
    f.changeChainOnRead(6);
    await expect(submitBrowserPublication(f.context, f.plan, f.journal)).rejects.toThrow(
      /network changed while checking/,
    );
    expect(f.prepare).toHaveBeenCalledTimes(1);
    expect(f.send).not.toHaveBeenCalled();
    expect(f.attempt()).toBeUndefined();
    expect(f.order).toEqual(
      Array.from({ length: 3 }, () => ["eth_chainId", "eth_accounts", "eth_chainId"]).flat(),
    );
  });

  it("prepares read-only and sends the exact validated transaction once with a persisted pending hint", async () => {
    const f = fixture();
    const plan = await prepareBrowserPublication(f.context);
    expect(f.send).not.toHaveBeenCalled();
    const result = await submitBrowserPublication(f.context, plan, f.journal);
    expect(result.status).toBe("submitted");
    expect(f.send).toHaveBeenCalledTimes(1);
    expect(f.order.indexOf("wallet-pending")).toBeLessThan(f.order.indexOf("eth_sendTransaction"));
    expect(f.attempt()?.status).toBe("submitted");
    await expect(submitBrowserPublication(f.context, plan, f.journal)).rejects.toThrow(
      "previous publication attempt",
    );
    expect(f.send).toHaveBeenCalledTimes(1);
  });
  it("refuses changed wallet, stale context and forged publication calldata before submission", async () => {
    const f = fixture();
    f.setAccount();
    await expect(prepareBrowserPublication(f.context)).rejects.toThrow("fee-paying wallet");
    expect(f.send).not.toHaveBeenCalled();
    const stale = fixture();
    stale.setCurrent();
    await expect(prepareBrowserPublication(stale.context)).rejects.toThrow("changed");
    const forged = fixture();
    forged.prepare.mockResolvedValue({ ...forged.plan, data: "0x1234" });
    await expect(prepareBrowserPublication(forged.context)).rejects.toThrow();
    expect(forged.send).not.toHaveBeenCalled();
  });
  it("refuses an internally valid plan for a different captured payer", async () => {
    const f = fixture();
    f.prepare.mockResolvedValue({ ...f.plan, payer: deployment.approvalPublisher.address });
    await expect(prepareBrowserPublication(f.context)).rejects.toThrow(
      "requested proposal and payer",
    );
    expect(f.send).not.toHaveBeenCalled();
  });
  it("requires explicit re-review when the fresh gas budget changes", async () => {
    const f = fixture();
    f.prepare.mockResolvedValue({ ...f.plan, gasLimit: "60000" });
    const result = await submitBrowserPublication(f.context, f.plan, f.journal);
    expect(result.status).toBe("changed");
    expect(f.send).not.toHaveBeenCalled();
    expect(f.attempt()).toBeUndefined();
  });
  it("does not submit when the pending attempt cannot be persisted", async () => {
    const f = fixture();
    await expect(
      submitBrowserPublication(f.context, f.plan, {
        read: f.journal.read,
        write: () => {
          throw new Error("storage blocked");
        },
      }),
    ).rejects.toThrow("storage blocked");
    expect(f.send).not.toHaveBeenCalled();
  });
  it("retains a late accepted hash after navigation and never retries or signs", async () => {
    const f = fixture();
    f.send.mockImplementation(async () => {
      f.setCurrent();
      return hash;
    });
    const accepted = vi.fn();
    const result = await submitBrowserPublication(f.context, f.plan, f.journal, accepted);
    expect(result).toMatchObject({ status: "submitted", transactionHash: hash });
    expect(accepted).toHaveBeenCalledWith(
      expect.objectContaining({ status: "submitted", transactionHash: hash }),
    );
    expect(f.attempt()).toMatchObject({
      status: "submitted",
      transactionHash: hash,
      calldataHash: keccak256(f.plan.data),
    });
    expect(
      f.request.mock.calls.every(
        ([input]) => !z.object({ method: z.string() }).parse(input).method.includes("sign"),
      ),
    ).toBe(true);
  });
  it.each([undefined, "not-a-hash", new Error("transport timeout")])(
    "keeps ambiguous attempts unresolved (%s)",
    async (returned) => {
      const f = fixture();
      f.send.mockImplementation(async () => {
        if (returned instanceof Error) throw returned;
        return returned;
      });
      await expect(submitBrowserPublication(f.context, f.plan, f.journal)).rejects.toMatchObject({
        kind: "unknown",
      });
      expect(f.attempt()?.status).toBe("wallet-pending");
      expect(f.send).toHaveBeenCalledTimes(1);
    },
  );
  it("clears only explicit wallet rejection", async () => {
    const f = fixture();
    f.send.mockRejectedValue({ code: 4001 });
    await expect(submitBrowserPublication(f.context, f.plan, f.journal)).rejects.toMatchObject({
      kind: "rejected",
    });
    expect(f.attempt()).toBeUndefined();
    expect(f.send).toHaveBeenCalledTimes(1);
  });
  it("returns the accepted hash even if subsequent persistence fails", async () => {
    const f = fixture();
    const result = await submitBrowserPublication(f.context, f.plan, {
      read: f.journal.read,
      write: (record) => {
        if (record?.status === "submitted") throw new Error("quota");
        f.journal.write(record);
      },
    });
    expect(result).toMatchObject({
      status: "submitted",
      transactionHash: hash,
      persistenceWarning: expect.any(String),
    });
    expect(f.attempt()?.status).toBe("wallet-pending");
  });
});

describe("optional onchain sharing presentation", () => {
  function render(overrides: Partial<PublicationControlsProps> = {}) {
    const noAction = () => {
      throw new Error("Rendering must not prepare, submit or clear publication");
    };
    return renderToStaticMarkup(
      createElement(PublicationControls, {
        proposal,
        deployment,
        payer,
        busy: false,
        onPrepare: noAction,
        onConfirm: noAction,
        onCancelPlan: noAction,
        onCheckAttempt: noAction,
        onAcknowledgeAttempt: noAction,
        ...overrides,
      }),
    );
  }
  it("has no sharing surface without configuration", () => {
    expect(render({ deployment: undefined })).toBe("");
  });
  it("discloses idle sharing and fees without enabling unavailable authority", () => {
    const markup = render({ payer: undefined });
    expect(markup).toContain('data-testid="publication-options"');
    expect(markup).not.toMatch(/data-testid="publication-options"[^>]*open=/);
    expect(markup).toContain("Public records · network fee");
    expect(markup).toContain("Publication does not execute the Safe transaction");
    expect(markup).toContain('disabled="" data-testid="prepare-proposal-publication"');
    expect(markup).toContain('disabled="" data-testid="prepare-approval-publication"');
  });
  it.each([
    { busy: true },
    { error: "Account changed; check the original publication." },
    { message: "Publication checked; this is not Safe execution." },
  ])("never collapses busy, error or status state: %j", (state) => {
    const markup = render(state);
    expect(markup).not.toContain('data-testid="publication-options"');
    expect(markup).toContain("Share onchain");
    if (state.error) expect(markup).toContain(state.error);
    if (state.message) expect(markup).toContain(state.message);
  });
  it("keeps the full active fee/privacy plan and confirmation visible", () => {
    const markup = render({ plan: fixture().plan });
    expect(markup).not.toContain("<details");
    expect(markup).toContain('data-testid="publication-plan"');
    expect(markup).toContain("50000");
    expect(markup).toContain(deployment.proposalPublisher.address);
    expect(markup).toContain("A published executable quorum can be used by another executor");
    expect(markup).toContain("Your wallet shows the network fee before you confirm");
    expect(markup).toContain('data-testid="confirm-publication"');
  });
  it.each(["wallet-pending", "submitted"] as const)(
    "keeps %s references and recovery actions visible",
    (status) => {
      const identity: Omit<PublicationSubmission, "status" | "transactionHash"> = {
        schemaVersion: "safu.publication-submission.v1",
        kind: "proposal",
        chainId: proposal.chainId,
        safe: proposal.safe,
        safeTxHash: proposal.safeTxHash,
        calldataHash: hash,
        payer,
        publisher: deployment.proposalPublisher.address,
      };
      const attempt: PublicationSubmission =
        status === "submitted"
          ? { ...identity, status, transactionHash: hash }
          : { ...identity, status };
      const markup = render({ attempt });
      expect(markup).not.toContain("<details");
      expect(markup).toContain('data-testid="publication-attempt"');
      expect(markup).toContain("Check publication");
      expect(markup).toContain("Acknowledge after checking wallet");
      expect(markup).not.toContain('data-testid="prepare-proposal-publication"');
      if (status === "submitted") expect(markup).toContain(hash);
      else expect(markup).toContain("Safu will not resend it automatically");
    },
  );
});
