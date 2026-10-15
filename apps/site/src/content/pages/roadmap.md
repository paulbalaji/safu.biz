---
title: Roadmap
description: Current features, work in progress, and future plans.
slug: roadmap
---

## Current

The local prototype covers the complete transaction flow:

- Prepare a proposal with a canonical transaction hash.
- Inspect the Safe’s current owners, threshold, and nonce.
- Sign with owner keys, check approvals, and simulate execution.
- Execute native transfers, token transfers, and batches directly through a Safe.
- Verify the execution outcome and refuse consumed-nonce retries.

This is a local command-line prototype using Safe 1.5.0 and ordinary owner signatures. The browser app is not live yet.

## In progress

The next experience is being designed around the same transaction and approval model:

- **Browser coordination:** a place to prepare, review, and exchange transaction proposals and approvals.
- **Device-based approval research:** passkeys and hardware-backed signing, with clear ownership and recovery rules.
- **Independent operation:** keeping proposals and approvals usable without relying on a single hosted coordinator.

This work is in the design and research stage.

## Future

- Passkey enrollment and approval, including accounts with different owner signing methods.
- Recovery tested with the Safu domain and original devices unavailable.
- Agent and API integrations that can propose work without gaining owner authority.
- A hosted application at **app.safu.biz**.

Security review, physical-device testing, and deployment verification will determine when these features are ready. There are no release dates yet.
