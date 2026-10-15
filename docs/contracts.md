# Contract provenance and execution fixtures

Safu currently has no production contracts. The contract workspace tests direct
execution against upstream Safe v1.5.0 with a singleton, factory-created proxy,
and three local EOA owners at threshold two. It does not add coordinator authority.

## Dependency policy

The layout follows the public Hyperlane monorepo's Foundry/Soldeer approach:
manifest and lock in Git, fetched dependencies under `contracts/dependencies/`,
and explicit import remappings. No Hyperlane source or infrastructure is needed.
Safu pins complete revisions in both manifest and lock, keeps fetched source
pristine, and fails dependency installation if downloads fail or either accepted
file changes. Normal CI installs dependencies; it does not update them.

| Dependency                                                                                | Released version | Immutable revision                         | License           |
| ----------------------------------------------------------------------------------------- | ---------------- | ------------------------------------------ | ----------------- |
| [Safe smart account](https://github.com/safe-fndn/safe-smart-account/releases/tag/v1.5.0) | 1.5.0            | `dc437e8fba8b4805d76bcbd1c668c9fd3d1e83be` | LGPL-3.0-only     |
| [Forge Standard Library](https://github.com/foundry-rs/forge-std/releases/tag/v1.11.0)    | 1.11.0           | `8e40513d678f392f398620b3ef2b418648b33e89` | Apache-2.0 OR MIT |

The release tags were checked against the public upstream Git repositories on
2026-10-15. Foundry is pinned to 1.5.0; Solidity is pinned to 0.8.30. Safe's default
upstream compiler is 0.7.6, so these generated local artifacts are **not** evidence
of released deployment bytecode identity.

Dependencies and build artifacts are generated locally and excluded from Git.
License texts are retained under `contracts/licenses/`. If a future change needs
an upstream modification, preserve pristine upstream source, put the change in
an explicit override with its own remapping, and document its exact source,
reason, license, and behavior tests. Do not edit fetched dependency files.

## Local runtime interfaces

Run the contract dependency install and build before consuming artifacts. Artifact
JSON exposes `abi` and `bytecode.object` (hex with `0x` prefix):

| Contract          | Artifact relative to repository root                         | Constructor                        |
| ----------------- | ------------------------------------------------------------ | ---------------------------------- |
| Safe              | `contracts/out/Safe.sol/Safe.json`                           | none                               |
| SafeProxyFactory  | `contracts/out/SafeProxyFactory.sol/SafeProxyFactory.json`   | none                               |
| MultiSendCallOnly | `contracts/out/MultiSendCallOnly.sol/MultiSendCallOnly.json` | none                               |
| TestToken         | `contracts/out/TestToken.sol/TestToken.json`                 | `(address holder, uint256 amount)` |

`TestToken` lives in `contracts/test/fixtures/` and is deliberately limited to a
local transfer fixture (`balanceOf`, `totalSupply`, `transfer`, `Transfer`). It is
not a production ERC-20 implementation or a token integration policy.

A local demo deploys Safe and SafeProxyFactory, encodes
`Safe.setup(owners, 2, address(0), hex"", address(0), address(0), 0, address(0))`,
and submits `factory.createProxyWithNonce(singleton, initializer, saltNonce)`.
Read the new Safe proxy address from `ProxyCreation`. Initialization is atomic
with proxy creation. The singleton itself is not the account.

Use the proxy for `getOwners`, `getThreshold`, `nonce`, `getTransactionHash`, and
`execTransaction`. Every hash includes all ten Safe transaction fields, the
chain ID, and the proxy address. EOA signatures are `r || s || v` over the EIP-712
hash, concatenated by ascending recovered owner address. No personal-sign retry
is needed or implied by this fixture.

For a batch, pack each inner call as operation `uint8(0)`, destination `address`,
value `uint256`, data length `uint256`, and raw data. Encode
`MultiSendCallOnly.multiSend(packedCalls)` and make the outer Safe transaction a
`DelegateCall` to the independently deployed upstream MultiSendCallOnly. Inner
calls are `Call` only; a nested delegatecall is not supported by that contract.

`execTransaction` does not take an explicit nonce; Safe uses its current nonce.
A previously signed transaction therefore fails after the nonce changes. Current
owners and threshold are also checked at execution time. With nonzero
`safeTxGas`, an inner failure can return false and consume the nonce even when
the outer transaction succeeds: verify the Safe execution outcome and destination
effects, not just the outer receipt status.

## Test evidence and limits

`SafeExecution.t.sol` covers native and token transfers, atomic MultiSend, quorum
changes, insufficient/duplicate/nonowner signatures, wrong nonce/chain/Safe,
replay refusal, and inner failure with a consumed nonce. Foundry fuzzing checks:

- A high-level EIP-712 reference encoder equals upstream Safe's assembly hash
  encoder across generated complete transactions, including dynamic calldata.
- Changing any signed transaction field invalidates the original signatures;
  wrong-nonce signatures fail against the implicit execution nonce.

These are local EOA execution tests. They do not prove passkey or physical-device
signing, recovery without a domain, production contract identity, an audited Safu
adapter, a public-chain execution, or a deployed coordinator.
