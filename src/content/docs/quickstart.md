---
title: Run the local prototype
description: Start with a disposable Safe on a local chain. Keep real funds and production keys out of the first experiment.
slug: quickstart
---

## Get the implementation

The transaction implementation lives in the separate `paulbalaji/safu` repository. Access is currently private. If you have access:

```sh
git clone git@github.com:paulbalaji/safu.git
cd safu
nvm use
pnpm install --frozen-lockfile
```

Use the repository’s `.nvmrc` and pinned `packageManager`. Foundry is required for local contract checks and Anvil execution. Follow the pinned Foundry version in the implementation repository rather than installing a floating nightly.

## Check the current state first

Read `README.md` for supported commands and `docs/STATE.md` for completed verification and remaining gates. The intended first milestone is a native transfer and MultiSend execution against a local Safe, with the transaction hash checked against the contract.

The prototype is being assembled. Exact CLI flags and demo commands will be documented after the combined implementation passes its checks. Do not infer mainnet readiness from a successful build or local demo.

## What the first flow should demonstrate

1. Construct an explicit proposal with every Safe transaction field, chain ID, and Safe address.
2. Check the hash against the Safe contract’s `getTransactionHash` result.
3. Inspect and sign the same proposal using disposable local owner keys.
4. Submit only after reading the current owners, threshold, and nonce from the chain.
5. Verify the receipt and the Safe’s success or failure event.

Negative cases belong in the same demonstration: altered proposal fields, wrong chain or nonce, duplicate/non-owner signatures, and insufficient quorum.

## Before using a real Safe

Read [supported scope](../scope/) and [security and recovery](../security/). Browser passkeys, physical-device acceptance, deployment checks, security review, and live transaction proof are distinct gates. Each needs explicit evidence.
