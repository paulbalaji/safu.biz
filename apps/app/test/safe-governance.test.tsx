import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createSafeGovernancePlan, type SafeStateSnapshot } from "@safu/core";
import { SafeGovernance, SafeGovernanceReview } from "../src/components/SafeGovernance.js";

const firstOwner = "0x1111111111111111111111111111111111111111";
const secondOwner = "0x3333333333333333333333333333333333333333";
const thirdOwner = "0x2222222222222222222222222222222222222222";

const state: SafeStateSnapshot = {
  chainId: 31337,
  safe: "0x4444444444444444444444444444444444444444",
  blockNumber: "123",
  version: "1.5.0",
  nonce: "7",
  owners: [firstOwner, secondOwner, thirdOwner],
  threshold: 2,
};

describe("guided owner-policy UI", () => {
  it("shows the observed threshold, ordered full owner addresses, and four entry points", () => {
    const html = renderToStaticMarkup(
      <SafeGovernance state={state} disabled={false} onReview={async () => undefined} />,
    );
    expect(html).toContain("Threshold 2 of 3");
    expect(html.indexOf(firstOwner)).toBeLessThan(html.indexOf(secondOwner));
    expect(html.indexOf(secondOwner)).toBeLessThan(html.indexOf(thirdOwner));
    expect(html).toContain("Add owner");
    expect(html).toContain("Replace");
    expect(html).toContain("Remove");
    expect(html).toContain("Change threshold");
  });

  it("presents the literal requested effect and observed basis", () => {
    const plan = createSafeGovernancePlan({
      state,
      change: { kind: "remove_owner", owner: secondOwner, threshold: 2 },
    });
    const html = renderToStaticMarkup(<SafeGovernanceReview plan={plan} />);
    expect(html).toContain(`Remove <code>${secondOwner}</code>`);
    expect(html).toContain("set threshold to 2");
    expect(html).toContain("nonce 7");
    expect(html).toContain("observed at block 123");
    expect(html).toContain("cannot make that state atomic with the signed call");
  });
});
