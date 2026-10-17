import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { decodeProposal } from "@safu/core";
import { ContractAbiCandidates } from "../src/components/ContractAbiCandidates.js";
import { TransactionExplanation } from "../src/components/TransactionExplanation.js";
import { SafeActivityDetails } from "../src/components/SafeActivityDetails.js";
import { api } from "../src/api.js";
import {
  cloneImplementationPacket,
  directPacket,
  implementationPacket,
  make,
  otherTarget,
  target,
  zero,
} from "./implementation-abi-fixture.js";
afterEach(() => vi.unstubAllGlobals());
describe("implementation lookup Review boundary", () => {
  const proposal = make(),
    call = decodeProposal(proposal).root;
  it("requires explicit root eligibility and refuses nested, delegatecall, zero and empty calls", () => {
    const render = (next = call, enabled?: boolean) =>
      renderToStaticMarkup(
        <ContractAbiCandidates
          chainId={1}
          proposalHash={proposal.safeTxHash}
          call={next}
          {...(enabled === undefined ? {} : { allowImplementationLookup: enabled })}
        />,
      );
    expect(render()).not.toContain('data-testid="lookup-implementation-abi"');
    expect(render(call, true)).toContain('data-testid="lookup-implementation-abi"');
    for (const next of [
      { ...call, path: [0] },
      { ...call, operation: 1 as const },
      { ...call, to: zero },
      { ...call, data: "0x" as const, selector: null },
      { ...call, data: "0x" as const },
    ])
      expect(render(next, true)).not.toContain('data-testid="lookup-implementation-abi"');
  });
  it("keeps optional lookup outside the frozen direct-evidence gate", () => {
    const markup = renderToStaticMarkup(
      <ContractAbiCandidates
        chainId={1}
        proposalHash={proposal.safeTxHash}
        call={call}
        frozenEvidence={directPacket()}
        allowImplementationLookup
      />,
    );
    expect(markup).toContain('data-testid="contract-abi-result"');
    expect(markup).toContain('data-testid="lookup-implementation-abi"');
    expect(markup).not.toContain('data-testid="lookup-contract-abi"');
  });
  it("offers root CALL lookup only in online explanation; offline Details offer no lookups", () => {
    expect(
      renderToStaticMarkup(<TransactionExplanation explanation={decodeProposal(proposal)} />),
    ).toContain('data-testid="lookup-implementation-abi"');
    expect(
      renderToStaticMarkup(
        <TransactionExplanation explanation={decodeProposal(make(undefined, 1))} />,
      ),
    ).not.toContain('data-testid="lookup-implementation-abi"');
    expect(
      renderToStaticMarkup(<SafeActivityDetails id="offline" proposal={proposal} />),
    ).not.toContain('data-testid="lookup-');
    expect(
      renderToStaticMarkup(
        <TransactionExplanation explanation={decodeProposal(proposal)} allowLookups={false} />,
      ),
    ).not.toContain('data-testid="lookup-');
  });
});
describe("implementation HTTP evidence boundary", () => {
  function respond(value: unknown, status = 200) {
    return vi.fn(
      async () =>
        new Response(JSON.stringify(value), {
          status,
          headers: { "Content-Type": "application/json" },
        }),
    );
  }
  it.each([implementationPacket(), cloneImplementationPacket()])(
    "uses a separate strict GET and accepts tagged implementation evidence",
    async (packet) => {
      const fetch = respond(packet);
      vi.stubGlobal("fetch", fetch);
      const signal = new AbortController().signal;
      expect(await api.implementationAbi(1, target, signal)).toEqual(packet);
      expect(fetch).toHaveBeenCalledOnce();
      expect(fetch).toHaveBeenCalledWith(
        `/api/contract-abi?chainId=1&address=${target}&mode=implementation`,
        { signal },
      );
    },
  );
  it.each([implementationPacket(8453), implementationPacket(1, otherTarget)])(
    "binds parsed evidence to independently supplied chain and target",
    async (packet) => {
      vi.stubGlobal("fetch", respond(packet));
      await expect(api.implementationAbi(1, target, new AbortController().signal)).rejects.toThrow(
        "does not match this call",
      );
    },
  );
  it.each([
    directPacket(),
    { ...implementationPacket(), slotWord: "0x" },
    { ...implementationPacket(), dispatch: "verified" },
    { ...cloneImplementationPacket(), targetRuntimeCodeHash: `0x${"00".repeat(32)}` },
    { ...implementationPacket(), extra: true },
  ])("refuses direct/invalid wrappers without broadening the old API", async (packet) => {
    vi.stubGlobal("fetch", respond(packet));
    await expect(api.implementationAbi(1, target, new AbortController().signal)).rejects.toThrow(
      "unexpected account data",
    );
  });
  it("keeps direct evidence v1 and sanitized optional source failures separate", async () => {
    vi.stubGlobal("fetch", respond(implementationPacket()));
    await expect(api.contractAbi(1, target, new AbortController().signal)).rejects.toThrow(
      "unexpected account data",
    );
    vi.stubGlobal(
      "fetch",
      respond(
        {
          error: {
            code: "abi_unavailable",
            message:
              "Implementation ABI lookup is unavailable. The original transaction is still available.",
          },
        },
        502,
      ),
    );
    await expect(api.implementationAbi(1, target, new AbortController().signal)).rejects.toThrow(
      "Implementation ABI lookup is unavailable.",
    );
  });
});
