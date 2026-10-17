# Optional contract ABI lookup

Online Review automatically looks up a direct ABI for an unresolved root CALL. Other calls keep explicit lookup controls. A valid composition target also loads its ABI after a short debounce.
Safu requests a Sourcify v2 contract record using only the chain and encoded
target address. Calldata, Safe address, proposal, wallet and signatures are not
sent to Sourcify. Importing, opening a review, signing and exporting do not start
lookups. The browser uses the same-origin read-only Safu service.

The service checks the record's chain/address and runtime match status, then
uses the configured RPC for four sequential reads: chain ID, latest header,
target code with EIP-1898 block hash and `requireCanonical`, and a final header
at the same height. The returned runtime must equal the record's onchain
runtime bytes. A missing capability, changed header, absent code or mismatch
refuses enrichment without an alternate RPC or unpinned fallback. A missing
Sourcify record, different runtime bytes and unavailable lookup have distinct
messages; none supplies an ABI or claims that no source exists elsewhere.

## What the result establishes

The versioned packet records chain, address, block number/hash, runtime hash,
Sourcify match identifier/status/times, normalized function definitions and their
digest. The core validates this packet independently, binds it to the expected
chain/address and recomputes each selector. A candidate must decode and re-encode
to the complete original calldata. All surviving candidates remain visible;
labels, function names and decoded strings are untrusted display text. Root
argument names are shown; nested values retain positional structure.

This associates an ABI with inspected code. It does not prove contract behavior,
transaction intent, source-provider honesty, chain finality or signing authority.
`match` permits differing compiler metadata and is displayed distinctly from
`exact_match`. Both still require byte-for-byte equality between the record's
stored deployed runtime and the current inspected runtime.

The direct lookup does not follow proxy implementations, facets or beacons.
The separate optional implementation observation below does not verify dispatch.
A proxy ABI may describe only administration. A batch's encoded target is not
proof of the code it dispatches; a zero target is not rewritten or looked up.
Delegatecall's storage and execution context remain explicit. Directory guesses
stay separate. A failed or incomplete lookup leaves raw transaction review usable.

Evidence belongs to the displayed block and is not a promise about a later
upgrade. The ABI digest covers the fixed normalized function/argument-label
projection, not source files, the complete raw ABI or semantic correctness.
No source text, NatSpec, external links or ABI-supplied HTML is rendered.

## Optional implementation observation

Online Review offers **Look up implementation ABI** only for a nonzero,
selector-bearing root CALL. It is explicit and independent of direct lookup,
including when direct evidence was captured during preparation. Offline Details,
nested calls and DELEGATECALL do not offer it. Direct and implementation results
remain separate, with one active ABI action and cancellation for the open call.
Neither interpretation wins, rewrites signed fields or supplies guided composition.

The service checks chain ID and header H, then reads the signed target's code.
An exact canonical 45-byte ERC-1167 runtime supplies the embedded implementation
address directly. Other code follows the existing fixed ERC-1967 slot observation.
The service reads implementation code, requests its Sourcify record and rechecks H.
Every state read requires H's block hash and canonicality. Clone success uses five
RPCs and one source GET; slot observation uses six RPCs and one source GET.
Zero/self/empty-code observations, observed EIP-7702 delegation indicators, source
mismatches and unsupported or changed block context refuse. Shortened vanity,
truncated and appended runtimes never produce canonical clone evidence. There is
no admin, beacon, proxiableUUID, recursive target or eth_call probe.

The existing strict `safu.implementation-abi.v1` packet retains the original target,
runtime hash, exact slot/full word including high bits and same-block implementation
ABI evidence. It still says **Dispatch unverified**: a nonproxy can populate that
slot, and routing or later upgrades can produce different execution.

A separate strict `safu.erc1167-implementation-abi.v1` packet records the complete
canonical target runtime, recomputed runtime hash and embedded implementation,
bound to the same chain and block as its nested ABI evidence. It describes the
observed forwarding mechanism and delegatecall storage context. Implementation
behavior, later code/state, effects and authority remain unverified. Neither packet
can seed guided composition or replace the signed target with the implementation.

The implementation address and chain are shared with Sourcify; calldata, owner
collection and wallet state are not added to that request. Direct lookup and its
response schema are unchanged. A source record with no usable ABI is a lookup
miss. The optional query is `mode=implementation`; the old slot-specific mode was
removed. Unknown or repeated modes refuse before work. Both modes share the limits
below; errors retain the original review and other evidence.

## Resource bounds

The source request has a three-second aborting deadline, no redirect or retry,
and a 256 KiB declared/actual UTF-8 JSON limit. Runtime code is capped at 64 KiB.
Each RPC response is capped at 1 MiB with a five-second transport timeout; the
whole action uses the existing ten-second read deadline. No provider URL or
credential is returned in diagnostics.

Each isolate permits one active ABI lookup without a queue, two source starts
per second, six attempts per minute per client IP and a bounded 512-entry rate
map. ABI reads also occupy the existing eight-slot shared admission limit and
30-read-per-minute IP budget. Source errors establish a bounded cooldown.
There is no service contract-evidence cache; repeated refresh performs fresh reads.
Browser implementation evidence uses an eight-entry context-bound cache with
60-second success and 30-second failure lifetimes. Explicit refresh bypasses it.
Decoding always rebinds the source packet to the complete current calldata.
These limits bound an isolate, not the upstream service's global quota.

Normalization accepts at most 128 ABI entries, 64 functions and 1,024 aggregate
input/component nodes before recursive conversion. Function/type/signature and
decode budgets are shared with the bounded directory decoder: 512-byte
signatures, 16 arguments per list, depth four, 64 type nodes, 64-element arrays,
1,024 visited values, 32 KiB estimated output and 256 KiB examined calldata.
Unsupported definitions and omissions make the interpretation incomplete.
Cancellation or changing the proposal/call discards late results. Lookup code
has no proposal mutation, approval, simulation or wallet callbacks.

These bounds do not establish Cloudflare Free CPU compatibility. Deployment,
billing, physical-wallet and public-chain acceptance remain separate gates.

## Verification

Core and service tests cover canonical independent encodings, selector collisions,
ambiguous labels, malformed types, deep/oversized inputs, digest/context changes,
runtime mismatches, block changes, unsupported EIP-1898, bounded transport bodies,
timeouts, cancellation and admission. The browser fixture exercises the built
React app and actual core decoder with controlled API packets at four widths.
The separate Worker fixture uses owned Anvil contracts and a synthetic source
record; it does not establish public Sourcify availability or deployed behavior.

The Worker fixture also uses original synthetic storage-directed, caller-intercepting
and fake-slot targets. All return conditional evidence, while actual local calls
prove the same observed slot need not imply the same execution. A separate exact
45-byte clone fixture checks embedded identity, storage context, fixed/dynamic
returns and revert forwarding. These fixtures do not attest OpenZeppelin or any
deployed proxy family.

Run `pnpm app:contract-abi`, `pnpm app:implementation-abi` and
`pnpm app:contract-abi-worker` after the workspace
build and pinned Chromium installation. Neither fixture deploys publicly or
uses production credentials.
