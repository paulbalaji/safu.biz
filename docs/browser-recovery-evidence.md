# Open retained publication evidence

**Open transaction** accepts a canonical proposal or an existing combined
`safu.approval-evidence.v1` JSON file from the [local recovery workflow](approval-publication.md).
The browser reconstructs its proposal and EOA signatures locally, then requests
the existing fresh Safe inspection before admitting the transaction and approval
collection into Review. It makes no wallet request during import.

This is a consumer of retained evidence, not a browser publisher or receipt
lookup. No publisher is publicly deployed. The file can contain fabricated chain
history: canonical bytes and genuine signature recovery do not establish receipt
inclusion, publisher runtime, chain consensus or finality. Review labels history
as unverified and keeps the supplied publication references separate from the
fresh account observation. Current owner membership, nonce, threshold, signatures
and execution readiness remain independently checked through the existing flow.
The fixed native-batch helper policy also applies to recovered proposals.

Removed owners' genuine approvals remain visible as excluded historical records.
Current-owner exports omit them. Future or consumed nonces are retained exactly;
the account check reports the conflict instead of rewriting the transaction.
Publication never grants owner/module authority. Revealing an executable quorum
can allow another payer to execute it; hiding evidence does not revoke signatures.

## Input and lifecycle

Files and pasted text are capped at 1 MiB of actual UTF-8 data. Exact format
discrimination precedes the shared schemas; malformed evidence does not fall back
to proposal parsing. The existing SDK bounds 256 selected approval logs, 32
approval receipts plus the proposal receipt, per-receipt log counts/data and
normalized evidence. Recovery yields between signatures and checks cancellation.
The existing 25-second signal covers queued import work and the fresh inspection.
Native file reading and module download may already be in progress when cancelled;
their late results cannot admit a transaction or start subsequent crypto/RPC work.

While a selected file is being read, Review is disabled. Cancellation or a failed
read clears that pending filename and preserves the previous input. Replacement,
paste, navigation and account changes invalidate old work. No partial evidence,
proposal, account identity or approval collection enters Review on recovery,
unsupported-network or inspection failure. Existing canonical proposal imports
use the same fresh inspection and do not load the optional recovery chunk.

Evidence is kept only in this tab, bound to the canonical proposal hash. Refreshing
the same transaction preserves it; editing or changing context clears it. Download
the evidence independently of the canonical proposal and current-owner approval
exports. Evidence downloads use compact normalized JSON without a trailing newline
so an input at the byte limit remains importable. A browser download request does
not prove that a file was saved successfully.

## Local verification

```sh
pnpm build
SAFU_RECOVERY_SCREENSHOTS=/tmp/safu-recovery-evidence pnpm app:recovery-evidence
SAFU_RECOVERY_EVIDENCE_REPORT=/tmp/safu-recovery-worker/report.json pnpm app:recovery-evidence-worker
```

The first fixture uses the built app with synthetic receipt/API data and genuine
local EOA signatures. The second uses actual CLI publication transactions,
original MIT publishers, an official Safe1.5 proxy/runtime, owned Anvil and the
actual same-origin Worker/default RPC transport. It deletes original input files,
imports only retained evidence in a fresh browser, reimports a compact download,
and executes with a separate payer. It checks full signed fields/hash, quorum,
version-correct receipt, nonce and recipient effects. Separate future-nonce and
removed-owner cases preserve historical records without granting readiness.

These are local fixtures, not a public publisher deployment, device test, audit,
public-network acceptance or finality proof. Production rollout remains separate.
