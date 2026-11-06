# Independent read-only recovery

The installed recovery page is a separate static build. It does not call the Safu
domain, same-origin Worker APIs, Safe Transaction Service or a wallet. It has no
signing, publication or execution controls. This is not a replacement execution
client, public publisher deployment, independent chain-consensus proof or physical
wallet qualification.

## Install before an outage

Use a trusted source checkout and the pinned toolchain/dependencies. Run:

```sh
pnpm build
pnpm --filter @safu/app preview:recovery --port 4174
```

Open the loopback address printed by Vite. The complete portable static directory
is `apps/app/recovery/dist`; keep every file together. Any trusted static HTTP
server can serve it. Relative assets support mounting beneath a path. Direct
`file://` module loading is not supported. The ordinary App/Worker deploy does not
publish this separate directory. No CDN, external fonts, analytics, service worker
or on-demand upstream install is needed once the static files and server exist.
Keep a trusted local server available too: a fresh checkout/dependency installation
is not an offline bootstrap. Installed assets must be trusted; this page cannot
authenticate its own distribution.

## Offline review

Open or paste a canonical `safu.proposal.v1`, an existing
`safu.proposal-approvals.v1` handoff, or combined `safu.approval-evidence.v1` evidence.
Shared Core validates canonical fields/hash and genuine EOA signatures. Invalid
signatures fail the entire recovery; they are not silently removed. All ten signed
transaction fields, chain, Safe and hash remain visible without interpreting
calldata as trusted intent. Compact proposal, evidence and historical-approval
downloads remain independent files.

Files are regular browser File snapshots capped at 1 MiB with fatal UTF-8 decoding;
pasted text is bounded by actual UTF-8 bytes. File decoding can finish after
cancellation, but its late result cannot start recovery or network work. Recovery
yields between signatures, is cancellable and has a 25-second deadline. Editing,
replacing, clearing or cancelling invalidates old operations. Failed recovery
never installs a partial result. The page does not use persistent browser storage.

Offline validity establishes neither historical receipt inclusion nor current
owner membership, nonce, threshold, execution or destination outcome. Recovered
approvals remain historical, even if a signer has since been removed. Losing the
original proposal is recoverable from combined evidence, but losing all retained
files is not: this page does not yet discover publication history or open cold
shared links.

## Explicit independent RPC observation

Enter a trusted public or browser-safe HTTPS RPC (HTTP only for loopback) with CORS
support, then explicitly check. Never enter private provider credentials. The URL
stays in tab memory, is masked and is absent from exports and user-facing errors.
The chosen provider necessarily sees your IP, Safe address and transaction fields.
Browser extensions, developer tools and an untrusted local server remain outside
this privacy boundary. URL usernames/passwords and fragments are refused.

The read-only transport allows only chain ID, block number/header, contract calls,
code and storage reads. It omits credentials/referrer, refuses redirects and has no
retry, multicall, CCIP callback, automatic refresh or alternative endpoint. Each
attempt is bounded to ten seconds; an operation to 25 seconds, sixteen calls,
1 MiB per response and 4 MiB aggregate response bytes. These are data/work limits,
not total process-memory limits. An individual busy block/header can exceed the
limit; refusal is not evidence that the Safe or transaction does not exist.

Core reads version, owners, threshold, nonce and transaction hash at one block;
runtime attestation recognizes the pinned official proxy/singleton bytecode there.
A block header is observed before the account reads and rechecked afterward.
Mismatched chains, hashes, runtime or reorg anchors fail without a new snapshot.
Changing the RPC or input clears the prior observation; failed/repeated checks
cannot leave it presented as current. No network failure erases valid offline
evidence. RPC outage and entirely offline use still permit offline review.

The result is explicitly an **RPC-reported snapshot**, not chain consensus or
finality, and ages immediately. Matching signatures/nonce do not mean execution
readiness: guards, modules, destination effects and execution receipt checks are
not performed. Signing/execution consumers must make their own fresh authority
checks. No file or RPC observation grants coordinator owner/module authority.

## Qualification

Focused tests cover genuine-signature offline recovery, malformed input, byte
limits, cancellation, restricted RPC methods/URLs, actual response limits, request
budgets and credential-safe failures. Fresh built browser and owned-chain
qualification must be recorded separately; neither tests nor this installed page
close physical-wallet, public-chain or no-retained-file recovery acceptance.
