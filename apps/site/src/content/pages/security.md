---
title: Security
description: How Safu handles approval, account authority, and recovery.
slug: security
---

## Account authority

Safu does not replace your owners or lower your threshold. Coordination, transaction previews, and agent suggestions cannot authorize a transaction. Execution must satisfy the account’s current rules onchain.

An agent can prepare a proposal without receiving a signing key. Owners approve the complete transaction, including its chain, Safe, nonce, destination, value, and calldata.

## Review before you approve

A readable summary is useful context. The signed payload is the source of truth. A convincing description, a successful simulation, or an approval count is not permission to move funds.

The prototype checks the transaction hash, current owners and threshold, signatures, and simulation before submission. It checks Safe execution events after inclusion; a successful outer transaction can still contain a failed action.

## Passkeys and recovery

Device-based approval is part of the plan. It needs more than a convenient sign-in flow: owner enrollment, mixed signing methods, lost devices, and recovery all affect who can authorize funds.

Recovery must also work if Safu’s website is unavailable. Passkeys, physical-device signing, and independent recovery are not supported yet. They need implementation and testing before they become account features.

## Where we are today

Safu is in early development. The current prototype exercises Safe 1.5.0 accounts with ordinary owner signatures on a local chain. The homepage transaction is an illustration.

There has been no security audit or production transaction rollout. The [roadmap](/roadmap/) separates the working prototype from planned features.
