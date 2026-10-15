# Contract execution fixtures

This workspace builds pristine, pinned Safe contracts for local execution tests.
It contains **no Safu production contract**, module, custom Safe, or privileged
queue. First-party tests and fixtures use MIT; upstream licenses are separate.

Install Foundry **1.5.0**, then run from the repository root:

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

The compiler is pinned to Solidity **0.8.30**, with Cancun EVM output. These locally
compiled fixtures do not claim bytecode identity with Safe's released deployment
artifacts (upstream defaults to Solidity 0.7.6). Production support must identify
the actual deployed code and configuration separately.

See [contract provenance and fixture interfaces](../docs/contracts.md) and
[third-party notices](../THIRD_PARTY_NOTICES.md).
