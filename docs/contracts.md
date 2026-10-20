# Contract provenance and execution fixtures

Safu has no publicly deployed first-party contracts. An original MIT stateless
proposal publisher now has a local receipt/recovery consumer; it grants no Safe
authority. Local fixtures exercise Safe 1.3.0, 1.4.0,
1.4.1, and 1.5.0, each as the base account and SafeL2 variant: eight released
implementations, factory-created proxies, and three EOA owners at threshold two.
The coordinator gains no owner or module authority.

## Dependency and compiler policy

Manifest and lock are committed, fetched dependencies live under
`contracts/dependencies/`, and imports use explicit remappings. Every dependency
uses an immutable revision. Installation fails on download errors or changes to
the accepted manifest/lock; normal CI never updates them. Upstream source,
author notices, and licenses remain pristine.

| Dependency             | Version | Immutable revision                         | License           |
| ---------------------- | ------- | ------------------------------------------ | ----------------- |
| Safe smart account     | 1.3.0   | `186a21a74b327f17fc41217a927dea7064f74604` | LGPL-3.0-only     |
| Safe smart account     | 1.4.0   | `e870f514ad34cd9654c72174d6d4a839e3c6639f` | LGPL-3.0-only     |
| Safe smart account     | 1.4.1   | `bf943f80fec5ac647159d26161446ac5d716a294` | LGPL-3.0-only     |
| Safe smart account     | 1.5.0   | `dc437e8fba8b4805d76bcbd1c668c9fd3d1e83be` | LGPL-3.0-only     |
| Forge Standard Library | 1.11.0  | `8e40513d678f392f398620b3ef2b418648b33e89` | Apache-2.0 OR MIT |

Release tags were checked against public upstream repositories on 2026-10-15.
See [third-party notices](../THIRD_PARTY_NOTICES.md) for source links and retained
licenses. No private contract or infrastructure dependency is required.

Foundry is pinned to 1.5.0. The eight release fixtures use the official pinned
`solc@0.7.6` JavaScript distribution, checked as
`0.7.6+commit.7338295f.Emscripten.clang`, through a small standard JSON bridge.
Profiles select Istanbul output, optimizer 200 runs, and metadata bytecode hash
`none`. This preserves the upstream default compiler version on Apple Silicon
and Linux without rewriting source. It does **not** claim identity with every
released build setting or any deployed bytecode.

First-party tests and the original 1.5.0 demo fixture retain Solidity 0.8.30 with
Cancun output. Tests deploy the older compiler's artifacts rather than importing
older implementations into their 0.8.30 compilation. Generated artifacts and
dependencies stay out of Git. Future upstream changes need explicit, documented
overrides; never edit fetched source.

The new publisher retains the default 0.8.30/Cancun compiler. Each 0.7.6 release
profile has its own empty source root and explicit upstream entrypoints so it
does not accidentally compile the first-party publisher. No upstream pin,
compiler, output setting or native first-party check changes. Its constructor
takes no arguments; the artifact is
`contracts/out/ProposalPublisher.sol/ProposalPublisher.json`. See
[proposal publication](proposal-publication.md) for its flat versioned encoding,
untrusted claimed hash, client validation and receipt measurements.

## Local runtime interfaces

Run `pnpm build` before reading artifacts. JSON exposes `abi` and
`bytecode.object` (hex with `0x` prefix). The release prefix is
`contracts/out/releases/<version>/`:

| Release             | Base / L2 artifact suffixes                                            | Factory suffix                                           |
| ------------------- | ---------------------------------------------------------------------- | -------------------------------------------------------- |
| 1.3.0               | `GnosisSafe.sol/GnosisSafe.json`, `GnosisSafeL2.sol/GnosisSafeL2.json` | `GnosisSafeProxyFactory.sol/GnosisSafeProxyFactory.json` |
| 1.4.0, 1.4.1, 1.5.0 | `Safe.sol/Safe.json`, `SafeL2.sol/SafeL2.json`                         | `SafeProxyFactory.sol/SafeProxyFactory.json`             |

Each prefix also contains `MultiSendCallOnly.sol/MultiSendCallOnly.json`. All of
these constructors take no arguments. The original demo still consumes
`contracts/out/Safe.sol/Safe.json`, `SafeProxyFactory.sol/SafeProxyFactory.json`,
and `MultiSendCallOnly.sol/MultiSendCallOnly.json` under `contracts/out/`.

`contracts/out/TestToken.sol/TestToken.json` takes `(address holder, uint256 amount)`.
Its source is a limited local transfer fixture under `contracts/test/fixtures/`,
not a production ERC-20 implementation or arbitrary token integration policy.

Deploy the selected singleton and matching factory. Encode
`setup(owners, 2, address(0), hex"", address(0), address(0), 0, address(0))` and pass
it to `factory.createProxyWithNonce(singleton, initializer, saltNonce)`.
Initialization is atomic. Decode `ProxyCreation` with that factory's ABI:
1.3.0 does not index the proxy argument; later releases do. The resulting proxy,
not the singleton, is the account used for reads and execution.

All eight variants use the same EOA transaction hash: all ten signed Safe fields,
chain ID, and proxy address. EOA signatures use `r || s || v`, concatenated by
ascending recovered owner address. Typed signatures use `v=27/28`; Safe personal-sign
signatures use `v=31/32` and the Ethereum message prefix over the raw 32-byte Safe
hash. Imported bytes are preserved. Safu's own signing action remains typed only,
with no personal-sign fallback. The separate signature publisher remains typed only.

For batching, pack each inner call as operation `uint8(0)`, destination `address`,
value `uint256`, data length `uint256`, and raw data. Encode
`MultiSendCallOnly.multiSend(packedCalls)` and use an outer Safe DelegateCall to
that release's independently deployed MultiSendCallOnly. Inner calls are Call only.

The exact official 1.4.1 helper artifact is separately retained at
`contracts/artifacts/safe-1.4.1/MultiSendCallOnly.json`. Its package integrity,
unchanged artifact bytes, license and full runtime identity are recorded in
[native batch runtime provenance](native-batch-runtime-provenance.json).
It is independent of the source-compiled release fixtures above. The helper
release need not match the Safe singleton release. Local Anvil installation of
its runtime at the canonical address is fixture setup, not evidence that a public
network has that deployment. Keep the upstream JSON bytes unchanged.

## Execution outcomes

`execTransaction` uses the Safe's current nonce; it has no explicit nonce argument.
Current owners and threshold also apply at execution. With nonzero `safeTxGas`,
an inner failure can return false and consume the nonce despite an outer
successful receipt. Verify the Safe outcome and destination effects.

ExecutionSuccess and ExecutionFailure share their event signatures across these
releases but differ in encoding:

| Release, including L2 | Topics                                    | Data                      |
| --------------------- | ----------------------------------------- | ------------------------- |
| 1.3.0                 | Event signature                           | Transaction hash, payment |
| 1.4.0, 1.4.1, 1.5.0   | Event signature, indexed transaction hash | Payment                   |

The shared receipt verifier selects this layout from freshly inspected `VERSION()`,
never proposal metadata. It requires one matching success from the exact Safe
address and hash, and rejects a reverted receipt, matching failure, removed logs,
malformed layouts, or duplicate matching success. SafeL2 inherits its base layout
and adds SafeMultiSigTransaction. Version/hash agreement identifies a supported
interface; it does not attest arbitrary singleton/proxy bytecode.

## Test evidence and limits

`SafeReleaseMatrix.t.sol` runs native/token/MultiSend effects, atomic failure,
changing quorum, insufficient/duplicate/nonowner signatures, wrong nonce/chain/Safe,
replay, inner failure, exact event encoding, and L2 event checks against all eight
variants. The original fixture retains the same suite. The 144 tests include
independent EIP-712 hash fuzzing and signed-field mutation refusal, with 256 cases
per property in every suite.

`pnpm safe:versions` builds and starts an isolated Anvil chain. Six variants use
exact official-runtime contract oracles and exercise actual CLI proposal,
inspection, signing, simulation, and execution. The two Safe 1.4.0 variants use
compiled contract oracles and prove that CLI simulation and execution refuse
before estimation or broadcast. The matrix checks native balances,
version-correct events, nonce consumption, owner ordering, nonowner and
insufficient-quorum refusal, and replay refusal. `pnpm demo` separately retains
native/ERC-20/MultiSend CLI coverage against an exact official Safe 1.5.0 account.
Both use public development keys, clean up their owned local state, and send no
public-chain transaction.

These are local EOA tests. They do not prove passkey or physical-device signing,
recovery, production bytecode identity, an audited Safu adapter, public-chain
execution, or a deployed coordinator. See [implementation state](STATE.md) for
separate local, CI, and deployment evidence.

## Execution runtime identity

The browser and CLI simulation boundaries separately verify the proxy code, slot-zero
singleton address and singleton code at its pinned block. The accepted hashes
come from official Safe npm artifacts and the published deployment registry,
with exact package integrity, source revisions and evidence recorded in
[contracts-runtime-provenance.json](contracts-runtime-provenance.json). Proxy
and singleton releases need not match after a migration; each must be recognized.

Recognized browser and CLI execution runtimes currently cover Safe and SafeL2 1.3.0,
1.4.1 and 1.5.0. Import, review, EOA approval and export also support 1.4.0, but
there is no accepted official 1.4.0 runtime artifact in this table. ZKsync-specific
runtimes are not inferred from EVM source builds. An unsupported runtime leaves
review and export available and refuses simulation and execution.

The exact upstream 1.3.0, 1.4.1 and 1.5.0 account artifacts used by owned local
fixtures are vendored with their own provenance under `contracts/artifacts`.
They remain LGPL-licensed upstream bytes and are distinct from the
metadata-disabled source fixtures in the eight-release matrix. Runtime identity
establishes known account code, not benign targets, guards, modules, owners or
simulation freshness at eventual inclusion.
