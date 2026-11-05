# Contract execution fixtures

This workspace builds pristine, pinned Safe releases for local execution tests
and an original MIT proposal publisher under `src/`. The publisher has no public
deployment or Safe authority. No module, custom Safe, or privileged queue is
introduced. Upstream licenses remain separate.

Use the repository's pinned Node/pnpm and Foundry **1.5.0**, then run from the root:

```sh
pnpm --filter @safu/contracts deps
pnpm --filter @safu/contracts build
pnpm --filter @safu/contracts test
pnpm --filter @safu/contracts lint
```

`deps` fails on download errors, an unexpected Foundry version, or a manifest/lock
change. It uses immutable Git revisions rather than mutable branches. To verify a
fresh reinstall, run `pnpm --filter @safu/contracts deps -- --clean` or
`cd contracts && sh scripts/deps.sh --clean` and review the unchanged lock.

## Release matrix

Each release builds both the base account and its additional-event L2 variant,
plus its own proxy factory and MultiSendCallOnly. The eight released fixtures are
compiled with upstream's default Solidity **0.7.6**, Istanbul output, optimizer
200 runs, and metadata bytecode hash disabled. These local builds do **not** claim
bytecode identity with a production deployment or every upstream build setting.

| Release | Immutable source revision                  | Base / L2 contract names  | Factory                |
| ------- | ------------------------------------------ | ------------------------- | ---------------------- |
| 1.3.0   | `186a21a74b327f17fc41217a927dea7064f74604` | GnosisSafe / GnosisSafeL2 | GnosisSafeProxyFactory |
| 1.4.0   | `e870f514ad34cd9654c72174d6d4a839e3c6639f` | Safe / SafeL2             | SafeProxyFactory       |
| 1.4.1   | `bf943f80fec5ac647159d26161446ac5d716a294` | Safe / SafeL2             | SafeProxyFactory       |
| 1.5.0   | `dc437e8fba8b4805d76bcbd1c668c9fd3d1e83be` | Safe / SafeL2             | SafeProxyFactory       |

Manifest, lock, and explicit remappings live in this workspace. Older releases
use distinct Soldeer dependency names so their source trees cannot overwrite one
another. The release profiles compile explicit upstream entrypoints, leaving
upstream source and licenses unchanged. No generated artifacts are committed.

The official npm `solc@0.7.6` distribution provides the same compiler on Apple
Silicon and Linux. `scripts/solc-0.7.6.mjs` checks its exact compiler version and
bridges only Forge's version and standard JSON requests. Forge supplies the source
contents; the bridge has no import callback or source rewriting. This avoids
relying on an Intel-only native compiler on Apple Silicon.

First-party Solidity tests remain on **0.8.30** with Cancun output and native
Forge formatting/lint checks. They deploy release bytecode using `vm.getCode`;
they do not import older implementations into a newer compiler. The existing
`out/Safe.sol/Safe.json` 1.5.0 fixture compiled with 0.8.30 remains a compiled
contract oracle; the local demo deploys the pinned official 1.5.0 singleton and
proxy artifacts. The release matrix uses `out/releases/` for its compiled oracles.

Release profiles isolate their `src` roots under `releases/<version>/src` and
continue compiling the explicit upstream entrypoints. Otherwise Forge would
also compile the new first-party `src/ProposalPublisher.sol` with Solidity 0.7.6.
Its default 0.8.30 build, formatting and lint coverage remain enabled; no fetched
source or compiler settings are rewritten. See [publication](../docs/proposal-publication.md)
for the exact canonical bytes, consumer boundaries and local receipt evidence.

The publisher artifact is `out/ProposalPublisher.sol/ProposalPublisher.json` and
takes no constructor arguments. `pnpm publication:demo` exercises genuine
Safe/SafeL2 hash oracles and recovery for all eight releases. Six variants execute
through the attested CLI; the two 1.4.0 variants prove CLI refusal, then execute
through the separate compiled contract oracle.

The source-built release artifacts remain semantic contract oracles and do not
match official deployment metadata. The owned CLI runtime fixture additionally
uses the pristine official account artifacts under `artifacts/safe-1.3.0`,
`artifacts/safe-1.4.1`, and `artifacts/safe-1.5.0`. It checks their pinned package
integrity, artifact hashes and exact runtime hashes. The singleton runtime is
installed before initialization and the proxy runtime after initialization. Safe
1.4.0 has no accepted artifact and remains a
simulation/execution refusal case.

## Artifact interfaces

Build before reading artifact JSON. Each artifact contains `abi` and
`bytecode.object` (hex with `0x` prefix). Paths relative to this workspace:

```text
out/releases/1.3.0/GnosisSafe.sol/GnosisSafe.json
out/releases/1.3.0/GnosisSafeL2.sol/GnosisSafeL2.json
out/releases/1.3.0/GnosisSafeProxyFactory.sol/GnosisSafeProxyFactory.json
out/releases/1.3.0/MultiSendCallOnly.sol/MultiSendCallOnly.json

out/releases/<1.4.0|1.4.1|1.5.0>/Safe.sol/Safe.json
out/releases/<1.4.0|1.4.1|1.5.0>/SafeL2.sol/SafeL2.json
out/releases/<1.4.0|1.4.1|1.5.0>/SafeProxyFactory.sol/SafeProxyFactory.json
out/releases/<1.4.0|1.4.1|1.5.0>/MultiSendCallOnly.sol/MultiSendCallOnly.json

out/TestToken.sol/TestToken.json
```

All singleton, factory, and MultiSend constructors take no arguments. TestToken
uses `(address holder, uint256 amount)` and lives under `test/fixtures/`; it is a
local transfer fixture, not a production token implementation.

For each account variant, deploy its singleton and matching factory, then encode
`setup(owners, 2, address(0), hex"", address(0), address(0), 0, address(0))` as the
initializer passed to `createProxyWithNonce(singleton, initializer, saltNonce)`.
Initialization is atomic. Read the proxy address using that factory artifact's
ABI: **1.3.0 ProxyCreation has no indexed proxy argument; later releases do**.
Use the proxy for account reads, hash calculation, and execution.

EOA hashing and signature packing are identical across this matrix: all ten Safe
transaction fields plus chain ID and proxy address, EIP-712 signatures in
ascending recovered owner address order. MultiSendCallOnly is invoked through an
outer Safe DelegateCall; inner operations are Call only.

## Nested ownership oracle

Run `pnpm safe:nested` from the root. An optional final argument writes a JSON
report, for example `pnpm safe:nested /tmp/safu-nested.json`. The fixture starts
its own loopback-only Anvil 1.5.0 on chain 31337, accepts no provider or key input,
and shuts down its child on success or failure. RPC responses are capped at 1 MiB,
submissions never retry, receipt waits are capped at ten seconds, and the campaign
has a three-minute RPC deadline. No public chain or Hyperlane infrastructure is
used. Only public development accounts sign.

The fixture deploys the pinned official Safe 1.5.0 singleton and proxies, checks
their runtime hashes, and initializes four accounts:

- Root: two of three EOA owners.
- Middle: the root Safe is its sole owner.
- Leaf: the middle Safe is its sole owner (three Safe levels in total).
- Mixed: the root Safe and one EOA must both approve (two of two).

Every constructed local proposal roundtrips through Core and agrees with the
deployed Safe's hash oracle. Outer EOA transactions use Core's current-state,
runtime-attested preparation and simulation before submission. Receipt checks
compare the submitted calldata, canonical block, Safe address/hash-specific
outcomes and consumed nonces. Native/ERC-20/batch cases independently check
destination effects; simulation alone is not counted as delivery.

| Scenario              | Assertions                                                                                                                                                            |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ordinary root         | Native delivery; Core and on-chain replay refusal                                                                                                                     |
| Two-level ownership   | Middle's native debit and recipient credit                                                                                                                            |
| Three-level ownership | Leaf ERC-20 transfer and MultiSend native/ERC-20 effects; all three Safe outcomes                                                                                     |
| Mixed owner types     | Oracle execution requires both owner slots; Core refuses the contract-owner slot                                                                                      |
| Invalid approvals     | Insufficient, duplicate, non-owner, wrong-hash, wrong-chain, future-nonce, unsupported contract/prevalidated encodings; on-chain caller, quorum and ordering refusals |
| Changed policy        | A newly raised threshold or swapped owner invalidates captured approvals even when their queued nonce becomes current; fresh quorum executes                          |
| Inner failure         | Outer and middle succeed while leaf emits `ExecutionFailure`, consumes its nonce and leaves token balances unchanged                                                  |
| Child nonce drift     | Parent's signed calldata stays identical while the child executes under a different nonce/hash; the originally captured child outcome remains unverified              |

### Authority limits

The nested oracle deliberately uses Safe's caller/prevalidated (`v=1`) owner
slots **only inside test-constructed calldata**. The parent Safe calls its child;
the deployer cannot use that slot directly. Safu's EOA validator still refuses
these slots and contract (`v=0`) encodings. This is not an EIP-1271 implementation,
nested-signing UI, recursive authorization policy, or contract-owner proposal
publication support. Cyclic ownership, deeper graphs, guards/modules and other
Safe versions are not qualified by this fixture; the separate release matrix
continues to cover ordinary EOA behavior across versions.

`execTransaction` calldata does not include the child's nonce. A caller-approved
child can therefore consume a different current nonce without changing the
parent's signed calldata. Also, a child can return `false` without reverting its
parent's low-level call. Neither an included outer transaction nor its successful
simulation establishes a captured child hash or destination outcome. Nested
signing support must address those authority boundaries separately.

These are owned synthetic chain checks, not physical-wallet, public-chain,
production deployment or live-account acceptance evidence.

**1.3.0 ExecutionSuccess and ExecutionFailure have a nonindexed transaction
hash** (one topic, hash and payment in data). **1.4.0, 1.4.1, and 1.5.0 index that
hash** (two topics, payment in data). SafeL2 inherits its release's layout and adds
SafeMultiSigTransaction. An outer successful receipt can still contain
ExecutionFailure, consume the nonce, and leave the destination unchanged.

## Evidence and limits

`SafeReleaseMatrix.t.sol` runs the same behavior suite against all eight released
variants. `SafeExecution.t.sol` also retains the original 1.5.0 build. Coverage
includes native/token transfers, atomic MultiSend, exact success/failure event
layouts and L2 events, initial and changed quorum, insufficient/duplicate/nonowner
signatures, wrong nonce/chain/Safe, replay, and inner failure with a consumed nonce.
Each suite fuzzes a complete EIP-712 hash against an independent high-level
encoder and checks that changing any signed field invalidates the signatures.

These tests prove local EOA behavior. They do not establish deployed bytecode
identity, passkey/device compatibility, recovery, an audit, public-chain execution,
or a deployed coordinator. See the [general fixture interfaces](../docs/contracts.md)
and [third-party notices](../THIRD_PARTY_NOTICES.md) for provenance and boundaries.
