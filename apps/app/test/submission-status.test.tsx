import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import {
  SubmissionStatus,
  restoredSubmissionMessage,
  missingSubmissionPlanMessage,
  type SubmissionStatusProps,
} from "../src/components/SubmissionStatus.js";

const hash = `0x${"ab".repeat(32)}`;
const safe = `0x${"12".repeat(20)}`;
const noAction = () => undefined;
function render(overrides: Partial<SubmissionStatusProps> = {}) {
  return renderToStaticMarkup(
    <SubmissionStatus
      chainName="Original network"
      transactionHash={hash}
      safe={safe}
      status="unverified"
      checking={false}
      onCheck={noAction}
      onAcknowledge={noAction}
      {...overrides}
    />,
  );
}
function visibleMarkup(markup: string) {
  return markup.replace(/<details\b[^>]*>[\s\S]*?<\/details>/g, "");
}

describe("compact submitted transaction reference", () => {
  it.each([
    ["pending", "Transaction submitted"],
    ["included", "Safe execution verified"],
    ["inner-failure", "Safe execution failed"],
    ["reverted", "Transaction reverted"],
    ["unverified", "Safe outcome unverified"],
  ] as const)("keeps the exact identity and actions visible for %s", (status, title) => {
    const markup = render({ status });
    const visible = visibleMarkup(markup);
    expect(visible).toContain(title);
    expect(visible).toContain("Original network");
    expect(visible).toContain(hash);
    expect(visible).toContain(safe);
    expect(visible).toContain('data-testid="submission-hash"');
    expect(visible).toMatch(/readonly=""/i);
    expect(visible).toContain('data-testid="check-submission"');
    expect(visible).toContain('data-testid="acknowledge-submission"');
    expect(visible).toContain("I have saved this hash; clear this reference");
    expect(visible).toContain("Inclusion is not final. Status checks never resubmit.");
    expect(markup).toContain("Inclusion is not finality; the chain can reorganize.");
    expect(markup).toContain("Status checks never resubmit the transaction.");
    expect(markup).not.toMatch(/<details[^>]*\bopen(?:[ =>])/);
  });

  it.each([restoredSubmissionMessage, missingSubmissionPlanMessage])(
    "discloses known routine reference explanation without hiding the unknown outcome: %s",
    (message) => {
      const markup = render({ message });
      expect(visibleMarkup(markup)).not.toContain(message);
      expect(markup).toContain(message);
      expect(visibleMarkup(markup)).toContain(
        "Safe outcome unknown. Inclusion alone does not establish success.",
      );
      expect(markup).toContain("Reference details");
    },
  );

  it.each([
    "The read service could not establish consistent transaction and receipt evidence. Keep the hash and check again.",
    "The included transaction does not match the reviewed sender, Safe, input, value or receipt context. The Safe outcome is unverified.",
    "The transaction matches the reviewed intent, but unique Safe outcome evidence is missing or inconsistent.",
    "Status could not be verified. Keep the hash and check your wallet or try another status check. Nothing was resubmitted.",
    "Unsupported outcome evidence.",
    `${restoredSubmissionMessage} Additional warning.`,
  ])("keeps all unrecognized or critical messages visible: %s", (message) => {
    expect(visibleMarkup(render({ message }))).toContain(message);
  });

  it("keeps fee changes and unavailable policy readback visible even after success", () => {
    const message =
      "The included gas limit or gas price differs from the simulation. ExecutionSuccess was checked, but the current owner policy could not be refreshed.";
    expect(visibleMarkup(render({ status: "included", message }))).toContain(message);
    expect(visibleMarkup(render({ status: "included" }))).toContain(
      "asset effects are not verified",
    );
  });

  it.each(["inner-failure", "reverted"] as const)(
    "does not hide failure or possible paid fees for %s",
    (status) => {
      expect(visibleMarkup(render({ status }))).toContain("Network fees may still have been paid.");
    },
  );

  it("retains pending monitoring and disables the same explicit actions", () => {
    const markup = render({
      status: "pending",
      monitoring: true,
      checking: true,
      acknowledgeDisabled: true,
    });
    expect(visibleMarkup(markup)).toContain('data-testid="automatic-submission-status"');
    expect(markup).toMatch(/data-testid="check-submission"[^>]*disabled/);
    expect(markup).toMatch(/data-testid="acknowledge-submission"[^>]*disabled/);
    expect(markup).toContain("Checking status…");
    expect(visibleMarkup(markup)).toContain("does not establish failure");
  });

  it("preserves optional original inclusion and safe explorer link boundaries", () => {
    const markup = render({ blockNumber: "123", explorerUrl: "https://example.test/tx/123" });
    expect(visibleMarkup(markup)).toContain("Inclusion block");
    expect(visibleMarkup(markup)).toContain("123");
    expect(markup).toContain('rel="noopener noreferrer"');
    for (const explorerUrl of ["javascript:alert(1)", "https://user:password@example.test/"])
      expect(render({ explorerUrl })).not.toContain("View transaction");
  });
});
