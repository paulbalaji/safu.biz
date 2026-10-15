# Optional contract ABI lookup

Browser review offers “Look up contract ABI” for an explicitly selected call.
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

Proxy implementations, facets, beacons and delegated execution are unresolved.
A proxy ABI may describe only administration. A batch's encoded target is not
proof of the code it dispatches; a zero target is not rewritten or looked up.
Delegatecall's storage and execution context remain explicit. Directory guesses
stay separate. A failed or incomplete lookup leaves raw transaction review usable.

Evidence belongs to the displayed block and is not a promise about a later
upgrade. The ABI digest covers the fixed normalized function/argument-label
projection, not source files, the complete raw ABI or semantic correctness.
No source text, NatSpec, external links or ABI-supplied HTML is rendered.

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
There is no contract evidence cache; repeated refresh performs fresh reads.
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

Run `pnpm app:contract-abi` and `pnpm app:contract-abi-worker` after the workspace
build and pinned Chromium installation. Neither fixture deploys publicly or
uses production credentials.
