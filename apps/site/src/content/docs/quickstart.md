---
title: Run the local prototype
description: Start with a disposable Safe on a local chain. Keep real funds and production keys out of the first experiment.
slug: quickstart
---

## Get the monorepo

The transaction core, CLI, contracts, and this website share the `paulbalaji/safu.biz` repository. Access is currently private. If you have access:

```sh
git clone git@github.com:paulbalaji/safu.biz.git
cd safu.biz
nvm use
pnpm install --frozen-lockfile
```

Use the root `.nvmrc` and pinned `packageManager`. Foundry is required for local contract checks and Anvil execution. Follow the pinned Foundry version in the repository rather than installing a floating nightly.

## Build and exercise the prototype

```sh
pnpm build
pnpm check
pnpm test
pnpm demo
```

The local demo owns its disposable chain and Safe fixtures. It prepares transactions, checks hashes against the Safe contract, signs with public development accounts, submits, and inspects execution results. Read the root `README.md` and implementation state for the exact evidence and remaining gates after integration. Do not infer mainnet readiness from a successful build or local demo.

The current CLI targets Safe 1.5.0 with EOA owners. Passkeys and a hosted application are planned work.

## Inspect the CLI

```sh
pnpm safu --help
```

The CLI exposes `propose`, `inspect`, `sign`, `simulate`, and `execute`. It reads proposals and owner-signature arrays from JSON files. Amounts and nonces use decimal strings. Output files must not already exist.

For an already deployed disposable local Safe, set `SAFE_ADDRESS` and `RECIPIENT_ADDRESS` to that local fixture, then prepare a native transfer:

```sh
mkdir -p tmp
pnpm safu propose \
  --chain-id 31337 \
  --safe "$SAFE_ADDRESS" \
  --to "$RECIPIENT_ADDRESS" \
  --nonce 0 \
  --value 10000000000000000 \
  --out tmp/proposal.json
pnpm safu inspect \
  --proposal tmp/proposal.json \
  --rpc-url http://127.0.0.1:8545
```

Use the Safe’s actual current nonce. The automatic demo shuts down its chain on completion; the manual example needs its own running local chain and deployed Safe.

`sign`, `simulate`, and `execute` read `SAFU_PRIVATE_KEY` from the local environment. Use disposable local keys. A signature file contains an array of owner signatures; collect the required current-owner quorum before execution. `execute` broadcasts after fresh checks and successful simulation. Preparation and inspection do not sign or broadcast.

## Before using a real Safe

Read [supported scope](../scope/) and [security and recovery](../security/). Browser passkeys, physical-device acceptance, deployment checks, security review, and live transaction proof are distinct gates. Each needs explicit evidence.
