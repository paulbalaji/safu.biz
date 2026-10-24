import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import {
  ExecutionActions,
  type ExecutionActionsProps,
} from "../src/components/ExecutionActions.js";

const connectWallet = () => undefined;
const noAction = () => undefined;

function render(overrides: Partial<ExecutionActionsProps> = {}) {
  return renderToStaticMarkup(
    <ExecutionActions
      phase="idle"
      canExecute={false}
      busy={false}
      deferred={false}
      automatic
      onSimulate={noAction}
      onExecute={noAction}
      {...overrides}
    />,
  );
}

describe("automatic execution status", () => {
  it("does not repeat the eligible no-wallet next step", () => {
    const markup = render({
      disabledReason: "Connect a wallet to pay network fees. It does not need to be a Safe owner.",
      onConnectWallet: connectWallet,
    });

    expect(markup).toContain('data-testid="execution-connect-wallet"');
    expect(markup).toContain("Connect wallet for fees");
    expect(markup).toContain("It does not need to be a Safe owner.");
    expect(markup).not.toContain('data-testid="automatic-execution-status"');
  });

  it("keeps the exact refusal and action while omitting the embedded automatic label", () => {
    const markup = render({
      compact: true,
      disabledReason: "Connect a wallet to pay network fees. It does not need to be a Safe owner.",
      onConnectWallet: connectWallet,
    });

    expect(markup).toContain("execution-actions-compact");
    expect(markup).toContain("Connect a wallet to pay network fees.");
    expect(markup).toContain("Connect wallet for fees");
    expect(markup).not.toContain("Automatic checks");
  });

  it.each([
    [
      "partial",
      { disabledReason: "Collect the current owner quorum before simulating execution." },
    ],
    [
      "queued",
      { disabledReason: "This queued proposal cannot execute until its nonce is current." },
    ],
    [
      "submitted",
      {
        disabledReason:
          "Resolve or acknowledge the previous submission reference before preparing another attempt.",
      },
    ],
    ["checking", { phase: "checking" as const, onConnectWallet: connectWallet }],
    [
      "checked",
      {
        phase: "checked" as const,
        canExecute: true,
        sender: "0x1111111111111111111111111111111111111111",
      },
    ],
    ["error", { error: "Execution check failed.", onConnectWallet: connectWallet }],
  ])("keeps the live status for %s state", (_state, overrides) => {
    expect(render(overrides)).toContain('data-testid="automatic-execution-status"');
  });
});

describe("deferred execution disclosure", () => {
  it("collapses only supporting controls while keeping the exact blockers visible", () => {
    const markup = render({
      deferred: true,
      sender: "0x1111111111111111111111111111111111111111",
      ownerInSnapshot: false,
      disabledReason: "Collect the current owner quorum before simulating execution.",
    });
    const details = markup.indexOf('data-testid="execution-details"');

    expect(markup).not.toMatch(/<details[^>]*\bopen(?:[ =>])/);
    expect(markup).toContain("Available after the checks above pass.");
    expect(markup.indexOf("Collect the current owner quorum")).toBeLessThan(details);
    expect(markup.indexOf("It does not need to be a Safe owner.")).toBeLessThan(details);
    expect(markup.indexOf("From wallet / network fee payer")).toBeGreaterThan(details);
    expect(markup.indexOf('data-testid="simulate-execution"')).toBeGreaterThan(details);
  });

  it.each([
    ["queued", "This queued proposal cannot execute until its nonce is current."],
    ["stale", "Refresh the current Safe snapshot before simulating execution."],
    ["missing inspection", "Inspect this proposal before simulating execution."],
  ])(
    "keeps the %s blocker visible without implying quorum is sufficient",
    (_state, disabledReason) => {
      const markup = render({ deferred: true, disabledReason });
      const details = markup.indexOf('data-testid="execution-details"');

      expect(markup).not.toMatch(/<details[^>]*\bopen(?:[ =>])/);
      expect(markup).toContain("Available after the checks above pass.");
      expect(markup.indexOf(disabledReason)).toBeGreaterThanOrEqual(0);
      expect(markup.indexOf(disabledReason)).toBeLessThan(details);
      expect(markup).not.toContain("after the current owner quorum");
    },
  );

  it.each([
    ["ready", { deferred: false }],
    ["checking", { deferred: true, phase: "checking" as const }],
    ["waiting", { deferred: true, phase: "waiting-wallet" as const }],
    ["checked", { deferred: true, phase: "checked" as const }],
    [
      "simulation",
      {
        deferred: true,
        simulation: {
          blockNumber: "123",
          blockHash: `0x${"11".repeat(32)}`,
          gas: "300000",
          gasPrice: "1",
          sender: "0x1111111111111111111111111111111111111111",
        },
      },
    ],
    ["error", { deferred: true, error: "Execution check failed." }],
  ])("renders %s state expanded", (_state, overrides) => {
    expect(render(overrides)).toMatch(/<details[^>]*\bopen(?:[ =>])/);
  });

  it.each([false, true])(
    "keeps unrelated busy work deferred in compact %s while preserving its safety guards",
    (compact) => {
      const markup = render({ deferred: true, busy: true, compact });

      expect(markup).not.toMatch(/<details[^>]*\bopen(?:[ =>])/);
      expect(markup).toContain('aria-busy="true"');
      expect(markup.indexOf('data-testid="execute-transaction"')).toBeGreaterThan(
        markup.indexOf("<details"),
      );
      expect(markup).toMatch(/data-testid="simulate-execution"[^>]*disabled/);
      expect(markup).toMatch(/data-testid="execute-transaction"[^>]*disabled/);
    },
  );

  it("keeps active status and errors outside the disclosure body", () => {
    const markup = render({
      deferred: true,
      error: "Execution check failed.",
      onConnectWallet: connectWallet,
    });
    const details = markup.indexOf('data-testid="execution-details"');

    expect(markup.indexOf('data-testid="automatic-execution-status"')).toBeLessThan(details);
    expect(markup.indexOf('data-testid="execution-error"')).toBeLessThan(details);
    expect(markup.indexOf('data-testid="execution-connect-wallet"')).toBeLessThan(details);
  });
});

describe("compact Review execution hierarchy", () => {
  it("keeps the fee-wallet action before collapsed supporting details and preserves the blocker", () => {
    const markup = render({
      compact: true,
      disabledReason: "Connect a wallet to pay network fees. It does not need to be a Safe owner.",
      onConnectWallet: connectWallet,
    });

    expect(markup).toContain("Connect a wallet to pay network fees.");
    expect(markup.indexOf('data-testid="execution-connect-wallet"')).toBeLessThan(
      markup.indexOf('data-testid="execution-details"'),
    );
    expect(markup).not.toMatch(/<details[^>]*\bopen(?:[ =>])/);
    expect(markup).toMatch(/data-testid="execute-transaction"[^>]*disabled/);
    expect(markup.match(/data-testid="execution-connect-wallet"/g)).toHaveLength(1);
  });

  it("defers idle execution furniture while keeping the actual controls mounted", () => {
    const markup = render({
      compact: true,
      deferred: true,
      disabledReason: "Collect the current owner quorum before simulating execution.",
    });
    const details = markup.indexOf('data-testid="execution-details"');

    expect(markup).toContain("execution-actions-deferred");
    expect(markup).toContain("Execution after owner approvals");
    expect(markup).toContain("Owner approvals and transaction submission are separate actions.");
    expect(markup.indexOf("Collect the current owner quorum")).toBeGreaterThan(details);
    expect(markup).toContain('data-testid="simulate-execution"');
    expect(markup).toContain('data-testid="execute-transaction"');
    expect(markup).not.toMatch(/<details[^>]*\bopen(?:[ =>])/);
  });

  it.each([
    ["policy refusal", { disabledReason: "This transaction cannot be executed by this browser." }],
    [
      "unknown inspection",
      { disabledReason: "Refresh the account check before simulating execution." },
    ],
    [
      "consumed nonce",
      { disabledReason: "Safe nonce 7 has been consumed. This proposal cannot execute." },
    ],
  ])("keeps an explicitly nondeferred %s visible", (_state, overrides) => {
    const markup = render({ compact: true, deferred: false, ...overrides });
    const details = markup.indexOf('data-testid="execution-details"');

    expect(markup).not.toContain("execution-actions-deferred");
    expect(markup.indexOf(overrides.disabledReason)).toBeLessThan(details);
    expect(markup).toMatch(/<details[^>]*\bopen(?:[ =>])/);
  });

  it.each([
    ["checking", { phase: "checking" as const }],
    ["wallet pending", { phase: "waiting-wallet" as const }],
    ["checked", { phase: "checked" as const, canExecute: true }],
    ["error", { error: "Execution check failed." }],
    [
      "result",
      {
        simulation: {
          blockNumber: "123",
          blockHash: `0x${"11".repeat(32)}`,
          gas: "300000",
          gasPrice: "1",
          sender: "0x1111111111111111111111111111111111111111",
        },
      },
    ],
  ])("initially expands compact %s evidence", (_state, overrides) => {
    const markup = render({ compact: true, deferred: true, ...overrides });

    expect(markup).not.toContain("execution-actions-deferred");
    expect(markup).toMatch(/<details[^>]*\bopen(?:[ =>])/);
  });
  it("puts checked actions and current payer before exact technical conditions", () => {
    const sender = "0x1111111111111111111111111111111111111111";
    const executor = "0x2222222222222222222222222222222222222222";
    const blockHash = `0x${"ab".repeat(32)}`;
    const markup = render({
      compact: true,
      phase: "checked",
      canExecute: true,
      sender,
      onConnectWallet: connectWallet,
      simulation: { blockNumber: "123", blockHash, gas: "300000", gasPrice: "1", sender: executor },
    });
    const details = markup.indexOf("<details");
    for (const content of [
      sender,
      'data-testid="execute-transaction"',
      'data-testid="simulate-execution"',
      'data-testid="execution-connect-wallet"',
      "Simulation passed",
      "this result does not guarantee execution",
    ]) {
      expect(markup.indexOf(content)).toBeGreaterThanOrEqual(0);
      expect(markup.indexOf(content)).toBeLessThan(details);
    }
    for (const content of [
      executor,
      blockHash,
      "300000",
      "wei per gas",
      "Simulation shares the proposal",
    ]) {
      expect(markup.indexOf(content)).toBeGreaterThan(details);
    }
    expect(markup).toContain('class="execution-heading sr-only"');
    expect(markup).toContain("Execution checked.");
    expect(markup).toContain("Execution details");
    expect(markup.match(/data-testid="execute-transaction"/g)).toHaveLength(1);
    expect(markup.match(/data-testid="execution-connect-wallet"/g)).toHaveLength(1);
  });

  it.each([
    ["checking", { phase: "checking" as const, canExecute: true }],
    ["wallet waiting", { phase: "waiting-wallet" as const, canExecute: true }],
    ["busy", { phase: "checked" as const, busy: true, canExecute: true }],
    [
      "blocked",
      {
        phase: "checked" as const,
        disabledReason: "The source check is unavailable.",
        canExecute: true,
      },
    ],
    ["unchecked", { phase: "idle" as const, canExecute: true }],
    ["not executable", { phase: "checked" as const, canExecute: false }],
  ])("keeps the explicit %s execution guard while foregrounding actions", (_state, overrides) => {
    const markup = render({
      compact: true,
      sender: "0x1111111111111111111111111111111111111111",
      ...overrides,
    });
    expect(markup.indexOf('data-testid="execute-transaction"')).toBeLessThan(
      markup.indexOf("<details"),
    );
    expect(markup).toMatch(/data-testid="execute-transaction"[^>]*disabled/);
  });
});
