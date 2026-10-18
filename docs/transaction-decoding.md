# Transaction explanations

Safu implements a pure, offline transaction reader in `@safu/core`, consumed by
the browser review and `safu decode --proposal <file>`. Browser review uses bounded public selector and [code-associated ABI lookups](contract-abi.md) as display evidence. [Background import jobs](background-imports.md) run the same versioned decoder.
Root calls can also use separately qualified [implementation evidence](contract-abi.md).
Guided token transfers have a separate [block-bound metadata read](token-transfers.md).

The goal is to explain the exact transaction owners are reviewing while keeping
its raw fields available. An explanation does not authorize execution, establish
contract safety, or prove what an execution will do.

## First slice

`decodeProposal` validates the canonical proposal and returns a separate,
JSON-safe `safu.explanation.v1` result bound to its chain, Safe, transaction hash,
exact calldata hash and decoder version. It does not modify the proposal,
its hash, or signing data. The CLI command needs neither RPC nor an owner key.

The implemented scope is:

- The complete Safe transaction envelope, including operation, target, native
  value, calldata, nonce, and gas/refund fields.
- Bounded expansion of recognized Safe MultiSend batches.
- Common token transfer and approval interpretations, with ambiguity preserved.
- A useful unknown result containing the original bytes and any decode failure.

Built-in candidates cover ERC-20, ERC-721 and ERC-1155 transfers/approvals and
the packed MultiSend shape. Every accepted candidate must re-encode to the
complete original calldata. Unknown or conservatively rejected encodings retain
their raw fields and an explanation; decoder refusal does not prove a transaction
would revert. No network lookup, arbitrary ABI input or metadata is used.

One shared budget permits at most 128 call nodes including the root, nesting
depth four, and 256 KiB of examined calldata. Dynamic arrays are limited to
64 elements before ABI decoding. The canonical input cap remains 128 KiB.
Budget exhaustion produces an explicit incomplete explanation with raw bytes
preserved. Signing and export do not depend on decoding success.

The optional signature lookup below preserves this offline behavior. No proposal
database or plugin framework is needed.

## Shared local analysis

`analyzeTransaction(unknown)` validates and hashes a canonical clone once, then
returns its proposal and explanation as an immutable result. Its `intents` getter
derives and freezes one projection only when needed. Review and expanded details
share this result; familiar summary paths avoid computing unused intent trees.
There is no global analysis cache or caller-supplied interpretation. The exported
TypeScript shape is not an authenticity proof: authority-bearing operations still
perform their existing independent validation and fresh account checks.

The standalone `decodeProposal` and `explainTransactionIntents` APIs retain their
existing output behavior. Independent old/new controls matched 220 accepted
outputs and 880 malformed or stale-context refusals. A local Chromium development
Review subset for a near-128-KiB batch improved from 57.4 ms median / 69.9 ms p95
to 23.8 ms / 34.3 ms on an M3 Pro. The result still exceeds one 60 Hz frame for
large inputs. These are local subset measurements, not production latency,
cold-start, heap or whole-page guarantees.

## Optional function lookup

Online Review automatically looks up the direct ABI for an unresolved root CALL
once its context settles. If no complete-calldata-compatible candidate is found,
it may query 4byte.directory with exactly the four-byte selector. It never sends
full calldata to that directory. Known standard candidates do not trigger this
fallback. Nested calls, delegatecalls and offline Details do not start automatic
external enrichment. Refresh/Retry remain explicit;
frozen composition evidence is reused. Cache scope, source and inspected block
remain visible, and late results cannot attach to another call.

The automatic activity consumer also examines visible Overview, Queue and History
proposal rows. History uses the current date ordering and type/search filters or the exact
selected proposal; incoming-only records never become proposal candidates.
Foreground, account, tab, filter and modal changes cancel work no longer selected.
The two-contract limit applies to target-associated ABI work; a later target may
still use remaining selector capacity. Results are rebound to each complete
calldata before rendering, and stronger matching target evidence keeps precedence.

Per imported Safe generation, the activity consumer retains at most two ABI
targets, four ABI starts and two directory starts. A shared admission window allows
six starts per minute and each session has a 25-second deadline. Changing tabs or
filters does not replenish those attempt counters. Queue may therefore consume
capacity before History; failed attempts remain spent until a new generation or
fresh browser context. This bounded enhancement does not promise all transaction
rows will resolve. Additional nested-call coverage and controlled refresh of
transient misses remain separate work. No new signing or execution authority is
inferred from a displayed method name.

The separate shared `decodeFunctionCandidates(data, evidence)` function validates
the `safu.function-signatures.v1` packet, recomputes each possible signature's
selector, then requires an exact full-calldata decode/re-encode. It handles
canonical integer, address, boolean, bytes, string, tuple and array types within
the limits below. Unsupported types remain uninterpreted. All surviving
interpretations remain **unverified function candidates**; even a single match
does not establish what the selected contract implements. Source and retrieval
time are displayed separately from signed/exported data. No directory labels
are used to scale units or infer effects.

Real collision fixtures include `transfer(address,uint256)` and
`workMyDirefulOwner(uint256,uint256)`, both `0xa9059cbb`, both fitting the same
complete calldata. Neither result order nor record age chooses an authority.
Directory pagination, omitted records, unsupported encodings and resource limits
remain explicit even when only one interpretation survives. A source failure or
late response cannot change the proposal, approvals or execution checks.

The service accepts at most 100 directory records in 64 KiB of actual streamed
bytes. Unsupported records are omitted without discarding valid neighbors; any
omission makes the result incomplete. Core examines at most 32 distinct signatures, each at most 512 ASCII
bytes, 16 arguments per tuple/list, 64 type nodes, type depth four, and static
array expansion at most 64 leaves per array type. Dynamic arrays are bounded to 64 entries;
dynamic byte/string arguments to 8 KiB each. Before viem decoding, one lookup
shares limits of 1,024 visited values, 32 KiB conservatively estimated display
output and 256 KiB of decode/re-encode calldata work. The canonical input cap
is still 128 KiB. Aliased offsets cannot multiply unbounded decoded output.
Truncation is displayed as incomplete, not as a unique or verified interpretation.

The selector lookup has a three-second aborting deadline, no redirects or retries,
two separate active slots, two uncached starts per second, and six attempts per
minute per client IP in each isolate. It does not occupy Safe/RPC read slots.
The cache holds at most 64 entries/512 KiB of serialized packets, for one hour
when nonempty and one minute when empty. It preserves original retrieval time
and completeness; source Retry-After establishes a bounded cooldown. None of
these isolate-local limits establishes a global upstream quota. A user can
cancel a lookup; changing proposal/call or leaving review discards late results.

These resource bounds do not prove Cloudflare Free CPU compatibility. The
existing browser-execution deployment budget and billing gate remain unchanged.

## Evidence and ambiguity

The optional contract lookup associates a Sourcify ABI with the target's own
runtime bytes at a named block. It does not resolve proxy implementations,
establish batch dispatch, or replace the independent directory candidates. See
[contract ABI lookup](contract-abi.md) for its privacy, resource and evidence limits.

Keep the following evidence distinct:

| Interpretation                | What it establishes                                                     |
| ----------------------------- | ----------------------------------------------------------------------- |
| Raw call                      | The target, value, operation, and bytes in the proposal                 |
| Signature candidate           | The bytes fit a possible function signature                             |
| ABI decode with code evidence | An ABI associated with the inspected contract code fits the bytes       |
| Semantic annotation           | An interpretation based on a stated standard or contract implementation |

A function selector is only four bytes. Multiple signatures can match it, and
multiple signatures can decode and re-encode the same complete calldata. A
public directory result stays unverified even when it roundtrips. Never promote
the first result, or the only result returned by a provider, into verified intent.
The [Solidity ABI specification](https://docs.soliditylang.org/en/latest/abi-spec.html)
defines the encoding and selector rules.

Bind each explanation to the canonical proposal hash, decoder version, and exact
input bytes. Attach source, retrieval time, ABI hash, code identity, and inspected
block where relevant. Preserve source paths and raw fields for nested calls.
Escape contract names, signatures, and strings as untrusted display text.

A verified source association does not prove benign behavior. Standard-shaped
calls, token metadata, address labels, and interface responses are also evidence,
not authority. Signing and execution retain their current chain, Safe, nonce,
owner, quorum, hash, and simulation checks.

## Safe batches

Safe MultiSend packs operation, target, value, data length, and calldata in order.
Decode against the [pinned upstream format](https://github.com/safe-fndn/safe-smart-account/blob/dc437e8fba8b4805d76bcbd1c668c9fd3d1e83be/contracts/libraries/MultiSend.sol),
checking every field before reading or allocating it. Reject malformed lengths,
truncated entries, unsupported operations, and trailing data.

Apply one shared budget across the entire tree: maximum bytes, calls, depth,
external reads, and execution time. Bound enrichment concurrency and stop queued
work after cancellation. Preserve readable siblings when an inner call remains
unknown, while clearly marking incomplete interpretation.

A matching selector alone makes a possible batch. Establish target identity with
chain and code evidence before presenting known MultiSend semantics. Distinguish
MultiSendCallOnly's restrictions. Always display delegatecall explicitly because
it executes target code in the caller's context. Native value attached to calldata
must remain visible alongside the function interpretation.

The batcher's version cannot be inferred from the Safe's version. Safe's 1.5.0
MultiSend libraries replace a packed zero target with the executing address;
older releases do not. Packed delegatecall does not forward its raw value field.
The reader preserves those fields and states the context uncertainty. Ordinary
CALL into MultiSendCallOnly also has a different execution context from a Safe
delegatecall. No effective target, token balance effect or batcher identity is
asserted without separate evidence.

## Standards and enrichment order

1. Parse the raw envelope and recognized batch structure without network access.
2. Offer built-in standard candidates: [ERC-20](https://eips.ethereum.org/EIPS/eip-20),
   [ERC-721](https://eips.ethereum.org/EIPS/eip-721), and
   [ERC-1155](https://eips.ethereum.org/EIPS/eip-1155). Show transfer amounts,
   spenders, token IDs, allowance changes, and collection-wide operator approvals
   distinctly. Retain base-unit integers when metadata is missing. ERC-20 and
   ERC-721 share `approve(address,uint256)`; the selector cannot establish whether
   the integer is an allowance or token ID.
3. Enrich unknown calls through optional public signature lookup. Query
   [4byte.directory](https://www.4byte.directory/docs/) with exactly a four-byte
   selector, recompute every returned signature's selector, and require a full
   calldata roundtrip. Preserve all admissible candidates and their source.
   Send only the selector, not the proposal. Bound pages, bytes, candidates, type
   complexity, timeout, concurrency, and cache size. An unavailable directory
   leaves an unknown call, not a failed proposal.
4. Resolve verified contract ABIs with code and block context. Prefer a fitting
   code-associated ABI over a directory guess, while retaining conflicting
   evidence. [Sourcify's current API](https://docs.sourcify.dev/docs/api/) uses v2
   contract lookup; its legacy v1 API has been retired. Record verification and
   match evidence rather than treating every returned ABI equally.
5. Add explicitly supported proxy families. Resolve
   [ERC-1967 implementation and beacon state](https://eips.ethereum.org/EIPS/eip-1967)
   and [ERC-1167 minimal proxies](https://eips.ethereum.org/EIPS/eip-1167) at the
   same block as code reads. Preserve proxy and implementation identities, cap
   hops, and detect cycles. [ERC-2535 diamonds](https://eips.ethereum.org/EIPS/eip-2535)
   require selector-specific facets. Unsupported resolution remains visible.

Keep signature caches separate from contract evidence. Contract evidence needs
chain, address, code hash, implementation or facet context, block, and decoder
version; an address-only cache can confuse chains and upgrades. Derived
explanations can be rebuilt. Preserve original proposals and source evidence.

Permit signatures and protocol-specific wrappers need separate supported
interpretations. For example, [ERC-2612](https://eips.ethereum.org/EIPS/eip-2612)
has domain, spender, amount, deadline, and signature context; it is not a transfer.

## Acceptance gates

- Explanation leaves canonical proposal bytes and hash unchanged; forged imports
  fail before enrichment.
- Independent MultiSend fixtures verify ordering, operation, and value. Tests
  cover every truncated header, excessive length/count/depth, malformed children,
  trailing bytes, and CallOnly restrictions.
- Collision fixtures preserve two signatures that both roundtrip. Wrong-selector
  entries, trailing calldata, duplicates, and excessive type complexity cannot
  create a verified interpretation.
- Approval tests distinguish allowance, token ID, unlimited allowance, revocation,
  and operator approval. Missing or malicious metadata never replaces raw values.
- Fixed-block proxy fixtures cover implementation changes, repeated addresses on
  different chains, missing code, wrong ABI evidence, cycles, and facet fallback.
- Lookup timeout, abort, rate limits, malformed pagination, oversized responses,
  and stale caches preserve usable raw output and stop avoidable queued work.
- Browser and CLI keep unknown calls reviewable, display delegatecall and native
  value clearly, escape untrusted text, and never request a signature automatically.

Simulation, execution receipts, and observed effects remain separate evidence.
A decoded transfer describes the requested call shape; it does not guarantee a
balance change or token compliance.

## Ownership and role request encodings

The canonical intent overlay recognizes `transferOwnership`, `renounceOwnership`,
`acceptOwnership`, `grantRole`, `revokeRole` and `renounceRole` only when their
complete fixed-shape calldata re-encodes exactly. Their labels describe requests;
selectors can collide and do not attest a target's interface or behavior.

Ownership transfer may apply immediately, start a pending two-step transfer, or,
for a zero new owner, cancel a pending transfer or revert. Acceptance contains no
encoded new-owner address. Role IDs remain literal bytes, and the address in
`renounceRole` is caller confirmation rather than a replacement administrator.
Renunciation may remove owner-only access. Delegatecall and encoded-child warnings
remain qualified by their actual context.

The app uses this interpretation in queue rows, expanded actions, local transaction
links and Review without additional network work. Existing directory and
source-associated ABI alternatives remain closed secondary evidence and are
rederived from the exact current bytes and context. These observations do not
establish dispatch, membership, effects or authorization.

`pnpm app:access-intents` checks queue and direct-link Review across Chromium and
WebKit at 320, 390 and 1280px. The focused core tests use literal ABI vectors; an
original Solidity interface and compiler `abi.encodeCall` oracle independently
check selectors and arbitrary role/address encodings. This proves encoding rather
than any deployed OpenZeppelin version or execution behavior.

## Upgrade and timelock request encodings

The shared overlay also recognizes `upgradeTo`, `upgradeToAndCall`, ProxyAdmin-style
`upgrade` and `upgradeAndCall`, and single-operation TimelockController-style
`schedule`, `execute` and `cancel`. A complete canonical ABI head, bounded bytes
tail and exact re-encoding are required. Setup and timelock payloads remain opaque;
their bytes are not inserted into the executed-call tree. Existing bounded MultiSend
children retain order and delegatecall context.

An upgrade encoding does not establish a proxy, admin, compatible implementation,
storage layout or successful dispatch. `upgradeTo` may also target a beacon;
nonempty setup bytes can request code execution in proxy storage. Timelock scheduling
requests a future operation; its delay is a duration. Execution does not establish
readiness, completed dependencies, permissions or effects. Cancellation supplies
only an operation ID. No derived operation ID, interface lookup or status query is
added by these interpretations.

Queue summaries show targets and payload sizes. Details and Review retain exact
arguments, calldata hash, raw signed fields and qualified ABI/directory alternatives.
Encoded native values use known chain units; attached Safe value is separate. Whole
days, hours or minutes are shown only when exact; raw seconds remain available.

`pnpm app:upgrade-intents` exercises 168 Chromium/WebKit queue, direct-link and Review
paths at three widths. Original Solidity compiler oracles and arbitrary-value fuzz
checks validate encodings, with malformed offsets, lengths, padding and budget
refusals tested separately. These checks do not attest deployed target behavior.

These browser commands use existing local source evidence for direct transaction
links, preserve unsaved-account Review refusal, and enter Review through explicit
canonical proposal import. Setting `SAFU_ADMIN_RETAINED_BROWSER=1` additionally
runs the original backend cold-recovery cases once that separate archive consumer
is present. That optional mode does not activate or qualify a production archive.

### Selected Review nested candidates

The local nested Review implementation reuses the same bounded directory scheduler
for immediate unknown CALL children inside a complete MultiSend encoding, including
DELEGATECALL parents. Child summaries can show a qualified candidate before expansion;
opening details adds no automatic read. Existing target ABI evidence takes precedence,
and full root/child identity is rechecked without changing transaction authority.
See [nested decoding](nested-decoding.md) for exclusions, shared-generation limits and
acceptance gates. This local change is not a release claim.
