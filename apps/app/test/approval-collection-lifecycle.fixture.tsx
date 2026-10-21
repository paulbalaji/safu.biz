import { useEffect, useLayoutEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import {
  ownerSignatureSchema,
  parseProposal,
  proposalInspectionSchema,
  type OwnerSignature,
  type ProposalInspectionSnapshot,
  type SafeProposal,
} from "@safu/core";
import { z } from "zod";
import { ApprovalCollection } from "../src/components/ApprovalCollection.js";

const input = z
  .strictObject({
    mode: z.enum([
      "normal",
      "mount-layout",
      "hash-layout",
      "snapshot-layout",
      "disabled",
      "hash-cancel",
      "owners-cancel",
      "unmount",
      "wrong-proposal",
    ]),
    proposal: z.unknown().transform(parseProposal),
    nextProposal: z.unknown().transform(parseProposal),
    inspection: proposalInspectionSchema,
    approvals: z.array(ownerSignatureSchema).length(2),
    nextApprovals: z.array(ownerSignatureSchema).length(2),
  })
  .parse(Reflect.get(window, "approvalLifecycleInput"));
const host = document.getElementById("root");
if (!host) throw new Error("Lifecycle fixture root missing");
const root = createRoot(host);
const trace: string[] = [];
const changes: OwnerSignature[][] = [];
let reads = 0;
let readsSettled = 0;
let releaseRead: (() => void) | undefined;
let unmounted = false;
const held = new Promise<void>((done) => {
  releaseRead = done;
});
const expected =
  input.mode === "hash-layout" || input.mode === "wrong-proposal"
    ? input.nextApprovals
    : input.approvals;
// Actual browser File and native text reader; only settlement is deliberately held.
const file = new File([JSON.stringify(expected)], "lifecycle-approvals.json", {
  type: "application/json",
});
const nativeText = file.text.bind(file);
Object.defineProperty(file, "text", {
  value: async () => {
    reads += 1;
    await held;
    return nativeText().finally(() => {
      readsSettled += 1;
    });
  },
});
function record(value: string) {
  if (trace.length >= 32) throw new Error("Lifecycle trace budget exceeded");
  trace.push(value);
}
function dispatchFile() {
  const field = document.querySelector("[data-testid=approval-files]");
  if (!(field instanceof HTMLInputElement) || field.disabled)
    throw new Error("Lifecycle file input must already be enabled");
  const transfer = new DataTransfer();
  transfer.items.add(file);
  field.files = transfer.files;
  // Deliberately synthetic layout-phase input, never a trusted-user timing claim.
  field.dispatchEvent(new Event("change", { bubbles: true }));
}
type Context = {
  proposal: SafeProposal;
  inspection: ProposalInspectionSnapshot;
  disabled: boolean;
};
const initial: Context = {
  proposal: input.proposal,
  inspection: input.inspection,
  disabled: false,
};
function Parent({ context, trigger }: { context: Context; trigger: boolean }) {
  const [entries, setEntries] = useState<OwnerSignature[]>([]);
  useLayoutEffect(() => {
    record(`parent-layout:${trigger}`);
    if (trigger) dispatchFile();
  }, [trigger]);
  useEffect(() => {
    record(`parent-passive:${trigger}`);
    document.documentElement.dataset.passive = "true";
  }, [trigger]);
  return (
    <ApprovalCollection
      {...context}
      entries={entries}
      onEntriesChange={(next) => {
        if (changes.length >= 2) throw new Error("Lifecycle entry-change budget exceeded");
        changes.push(next);
        setEntries(next);
      }}
      onBusyChange={(value) => record(`busy:${value}`)}
    />
  );
}
function mount(context: Context, trigger: boolean) {
  flushSync(() => root.render(<Parent context={context} trigger={trigger} />));
}
function release() {
  if (!releaseRead) throw new Error("Lifecycle read control missing");
  releaseRead();
}
const control = {
  begin() {
    if (input.mode === "hash-layout")
      mount(
        {
          ...initial,
          proposal: input.nextProposal,
          inspection: { ...input.inspection, contractHash: input.nextProposal.safeTxHash },
        },
        true,
      );
    else if (input.mode === "snapshot-layout")
      mount({ ...initial, inspection: { ...input.inspection, blockNumber: "124" } }, true);
    else if (input.mode !== "mount-layout" && input.mode !== "normal") dispatchFile();
  },
  cancel() {
    if (input.mode === "unmount") {
      flushSync(() => root.unmount());
      unmounted = true;
    } else if (input.mode === "disabled") mount({ ...initial, disabled: true }, false);
    else if (input.mode === "hash-cancel")
      mount(
        {
          ...initial,
          proposal: input.nextProposal,
          inspection: { ...input.inspection, contractHash: input.nextProposal.safeTxHash },
        },
        false,
      );
    else if (input.mode === "owners-cancel")
      mount(
        {
          ...initial,
          inspection: {
            ...input.inspection,
            owners: [
              ...input.inspection.owners.slice(0, 1),
              "0x3333333333333333333333333333333333333333",
            ],
          },
        },
        false,
      );
    else throw new Error("Lifecycle cancellation mode missing");
  },
  release,
  state() {
    return {
      mode: input.mode,
      reads,
      readsSettled,
      changes,
      trace,
      count: host.querySelector("[data-testid=approval-count]")?.textContent?.trim() ?? null,
      message: host.querySelector("[data-testid=approval-message]")?.textContent ?? null,
      error: host.querySelector("[data-testid=approval-error]")?.textContent ?? null,
      busy: host.querySelector("[data-testid=approval-files]")?.hasAttribute("disabled") ?? false,
    };
  },
  cleanup() {
    release();
    if (!unmounted) flushSync(() => root.unmount());
    unmounted = true;
  },
};
Reflect.set(window, "approvalLifecycle", control);
mount(initial, input.mode === "mount-layout");
document.documentElement.dataset.ready = "true";
