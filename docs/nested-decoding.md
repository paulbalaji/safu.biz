# Automatic nested decoding in Review

This local implementation adds optional 4byte.directory labels to immediate unknown
CALL children of a selected generic MultiSend Review. It uses the existing provider
and scheduler. It does not fetch when importing source pages, expand unknown bytes as
new call trees, or change signing, simulation, nonce, fee, quorum or execution checks.
Local controlled browser acceptance passed eight contexts / 52 API calls across Chromium
and WebKit at 390/1280 widths, with zero wallet/external calls and exact proposal
downloads. Independent final review, CI and release remain separate gates.

The canonical parent may be DELEGATECALL. Its helper/runtime warnings remain visible;
a recognized MultiSend encoding does not establish the target's implementation.
Only complete immediate raw CALL children with a nonzero target and selector qualify.
Known built-in/administrative actions, child DELEGATECALLs, deeper batches and incomplete
parents stay outside this automatic slice. The first 40 eligible children are
considered under the existing 128-node, depth-four and 256 KiB decoder bounds.

A complete packet with exactly one full-calldata-compatible interpretation may label
a child as a **Directory candidate** before its details open. Collisions, incomplete
packets and mismatching bytes cannot provide a unique label. Each result binds the
chain, Safe, canonical root hash, child path, operation, target, value and calldata
hash. The original bytes and operation remain available. Target ABI evidence obtained
through the existing explicit child lookup takes precedence, while each source keeps
its own provenance and limitations. Neither is proof of effects or execution.

## Work and lifecycle

The parent Review owns the automatic controller; child expansion does not create
another lookup. Nested children use directory reads only. They share the activity
scope/generation's two selector starts, the six-start-per-minute admission ledger,
600 ms spacing, bounded caches and 25-second active-session deadline. They consume
no automatic ABI target slots. A Queue that already spent both selector attempts can
leave Review children raw. Cache expiry alone does not replenish attempts.

Live selection changes preserve the current session deadline. Review exit, hidden
page, dialogs, scope/root replacement and busy wallet operations stop obsolete work;
late results cannot change the current root's labels. A later active session gets its
own 25 seconds but retains the generation's spent starts. Background-import capability
must be available, as for the existing optional activity enrichment. Manual lookups
remain explicit and retain their existing independent limits.

## Acceptance scope

Focused tests use independently packed MultiSend bytes, canonical proposal hashes,
full-byte decoder roundtrips, public selector collisions, wrong-root/path/target/value
refusals, structural and 40-child boundaries, shared admission and fake-clock
cancellation. They do not establish a public nested transaction or target behavior.
The controlled browser fixture covers selected Review at mobile and desktop widths
in both engines, exact API ledgers, no wallet calls, manual ABI precedence, unchanged
proposal downloads and held-response cancellation. This is controlled App evidence, not a public provider or transaction proof.

Automatic nested Queue/History display, deeper descendants, automatic proxy ABI work
and recovery of transient negative evidence remain future consumers.
