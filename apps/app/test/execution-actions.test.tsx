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
