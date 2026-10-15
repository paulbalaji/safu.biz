# Implementation state

This document tracks the current source, supported behavior, and remaining
verification gates. It does not attest a deployed public-chain account.

## Implemented

- One personal `paulbalaji/safu.biz` monorepo, MIT first-party source and explicit
  third-party notices. No private organization dependency is required.
- Shared strict `safu.proposal.v1` envelope with canonical decimal uint256 fields,
  checksummed addresses, bounded calldata, and recomputed Safe EIP-712 hash.
- EOA signature recovery, duplicate/current-owner checks, low-s validation,
  deterministic owner sorting, and current-threshold packing.
- CLI proposal export, block-pinned chain/hash/quorum inspection, local signing,
  simulation, and direct Safe execution. Success requires a matching Safe event,
  not merely a successful outer receipt. Accepted hashes are reported before
  receipt waiting. Inclusion is distinct from finality.
- Pinned released Safe 1.5.0 and forge-std through Soldeer, with pristine upstream
  source and independent Foundry success/refusal/fuzz fixtures.
- Isolated Anvil CLI demo for native/ERC-20/MultiSend effects and nonce replay
  refusal, plus TypeScript-to-contract hash oracle cases.
- Static Astro marketing/docs source, deterministic builds, separate deployment
  outputs, accessible responsive layout, and no client JavaScript in initial pages.
- Zero-debt quality baseline, owned-source inventory, merge-base checks,
  refusal-path/lifecycle tests, pinned Depot CI steps, and complete-history secret scan.

## Supported transaction scope

The initial transaction fixture is Safe 1.5.0 with EOA owners. The CLI constructs
zero-refund transactions by default. Imported proposals retain all signed fields
and must simulate successfully before broadcast. A caller supplies the target
Safe and RPC; the client does not yet attest live singleton/proxy bytecode.
Arbitrary ERC-20 behavior and external target semantics need their own analysis.

The Safe itself checks live authority during execution. API-side policy,
simulation, cached readiness, or a proposal does not grant authority.

## Next slices

1. Browser ES256/WebAuthn contract-owner signing using released pinned contracts,
   physical mobile/YubiKey tests, mixed owners, and domain-independent recovery.
2. Compare a minimal publisher/direct execution flow with the zero-delay OZ queue
   experiment, then implement reconstructible proposal/assertion coordination.
3. Add the application at `app.safu.biz` using the shared domain core. Qualify
   Workers/runtime/database consistency before adopting hosted persistence.
4. Evaluate native Secure Enclave/PIV signing separately, with review of any new
   owner adapter. Preserve one logical vote per human in team configurations.

## Verification and release

Local and CI results, deployed Worker versions, custom-domain activation, device
tests, contract audit, and public-chain execution are separate gates. The transaction implementation is a local prototype. The static website has its own
deployment evidence in `apps/site/docs/STATE.md`. Do not describe planned signing methods,
recovery, hosted coordination, or live contract compatibility as supported until
their acceptance evidence exists.

## Bootstrap evidence

Local verification passed the complete build, quality/type/format checks, 24 core
tests, eight CLI subprocess tests, 15 Foundry tests (including two fuzz tests with
256 runs each), eight quality lifecycle tests, and eight generated HTML checks.
The CLI demo executed native, ERC-20, and MultiSend transactions against an owned
isolated Anvil instance, verified destination effects and nonce three, compared
16 TypeScript hashes with the deployed Safe, and refused consumed-nonce retries.
The same checks passed on Linux in the personal Depot organization at source
`a8cda8c62d96c935902b2ae36fbf90ba47d3492f`: workflow
[`hfd0ml0hcx`](https://depot.dev/orgs/btnr1wk3ww/workflows/hfd0ml0hcx). Both
`ci / verify` and `ci / secrets` reported success from Depot Code Access.
