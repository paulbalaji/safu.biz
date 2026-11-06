# Bounded publication history

`publication-scan` discovers references without knowing publication transaction
hashes in advance. It reads one explicit range for one chain, Safe and pair of
publisher addresses. It does not read a signing key, submit transactions, inspect
current Safe ownership or create a hosted pending queue. No publisher is publicly
deployed; the working end-to-end consumer uses an owned local Anvil.

The separately installed [independent recovery page](independent-recovery.md#find-publications-without-original-files)
also exposes explicit proposal selection and a separate signature range through
this same Core scanner. It has no signing or publishing controls. Its browser
transport adds stricter 1 MiB response/4 MiB aggregate limits; browser qualification
is recorded separately from the CLI fixture below.

## Find and select a proposal

Supply canonical decimal heights spanning one to ten inclusive blocks. Both
publisher addresses are explicit, even for proposal discovery.

```sh
pnpm safu publication-scan --chain-id 31337 --safe <safe> \
  --proposal-publisher <proposal-publisher> --approval-publisher <approval-publisher> \
  --from-block 10 --to-block 19 --rpc-url http://127.0.0.1:8545 \
  --out proposals-page.json
```

The proposal page contains recovered canonical proposals and their receipt/log
references. Different proposals at the same Safe nonce remain separate choices.
Select one `publications[].reference` and save that reference object as
`proposal-reference.json`. Selection is explicit; the scanner does not choose a
transaction for you.

## Find approvals for that proposal

```sh
pnpm safu publication-scan --chain-id 31337 --safe <safe> \
  --proposal-publisher <proposal-publisher> --approval-publisher <approval-publisher> \
  --from-block 10 --to-block 19 --proposal-reference proposal-reference.json \
  --rpc-url http://127.0.0.1:8545 --out approval-references.json
```

The selected proposal may have been published outside this approval range. Its
receipt counts toward the same page budget. The output is the existing strict
approval-reference manifest, directly usable by `approval-publication-import --references approval-references.json`; run
`pnpm safu --help` for its input and output flags. If no valid signatures are
found, the command reports that result and writes no manifest. An existing
output path is refused before RPC. New files are exclusive and owner-readable.
The command also prints its bounded output to stdout; stderr reports scope,
coverage, rejection and duplicate counts. Downloaded signatures are public data,
not private signing keys.

Every candidate is checked before deduplication. False publisher hash/owner
claims are rejected, valid duplicate signatures count once per owner, and the
earliest validated reference is retained. A second valid encoding from the same
owner still supplies one vote. A signature can be historically valid while its
owner has since been removed or the nonce consumed. The scanner does not filter
those into a claimed current quorum. The unchanged combined importer separately
checks current Safe state; execution requires its own fresh checks.

## Coverage and failure behavior

`coverage.status` is `rpc-reported-range`. Receipt/log and block-header agreement
checks consistency of the RPC evidence, including a second read of all source
heights and the named range-end anchor. It cannot prove that the provider omitted
nothing, that a chain has finalized, or that an address is an official publisher.
`publisherStatus` remains `unattested`; `currentStateStatus` remains `unverified`.

`nextFromBlock` is only the next explicit height. There is no automatic scan loop,
trusted persisted cursor, pending-state inference or unbounded backfill. Choose
the next range yourself and establish your own overlap/reorg policy. A conflicting
header, malformed/out-of-scope log, receipt mismatch, transport failure, resource
limit or cancellation fails the whole page without a successful page/cursor.
Semantically invalid canonical publications are counted separately. Reduce the
range when a page exceeds its budget; do not treat a refused page as empty.
The publishers are permissionless: spam or legitimate activity can exceed a
budget within a single block, where shrinking the range cannot help. This reader
cannot discover that block; independently obtained exact receipt/log references
can still be supplied to the existing importer, within its separate limits.
There is no automatic fallback or claim that the missing block was covered.

Each page permits at most 32 matching logs, eight distinct receipts including the
selected proposal, 3 MiB aggregate receipt data, and 1 MiB compact result data.
These data limits are not total process-memory limits: retained hex strings,
metadata and temporary parsing/output buffers also consume memory. Existing
per-receipt limits also apply. The CLI additionally bounds each actual
HTTP response to 3 MiB, each request to ten seconds and the whole operation to
30 seconds, yielding between cryptographic records. Pretty JSON must also fit
1 MiB. Calls are sequential and cancellation prevents avoidable later work.
The SDK subpath `@safu/core/publication-history` accepts caller-injected clients;
SDK consumers must supply transport time/body limits and an appropriate signal
and cooperative yield.

At the maximum eight distinct source heights plus a separate range-end height,
the reader performs at most 28 RPC requests. Exact-receipt import and fresh Safe
inspection are additional, separate work. Ten-block pages are a conservative
compatibility policy, not an economical all-history index: one million blocks
would require 100,000 explicit pages before counting receipt/header reads.
Provider limits, entitlements, pricing and chain finality need qualification
before public use.

## Local acceptance

`pnpm history:demo` deploys official Safe 1.5.0 and the two first-party publishers
on a fresh owned Anvil, publishes competing proposals, signatures, false claims
and duplicates, deletes the original files, and discovers references in fresh
keyless CLI processes. It imports the selected manifest through the unchanged
consumer and verifies a genuine Safe execution event, nonce and destination
balance. Cancellation and an actual range-anchor reorg are separate refusal
witnesses. The reorg deliberately removes the earlier execution after its effects
were observed; the fixture does not claim that execution remained final.

This is local acceptance. It does not qualify public publisher deployments,
provider completeness, chain finality, physical wallets or a public rollout.
