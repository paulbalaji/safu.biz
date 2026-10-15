---
title: Architecture
description: How transactions move from a proposal to owner approval and execution.
slug: architecture
---

## Agents propose. Owners approve.

Preparing a transaction should not require permission to move funds. A human or an agent can put a proposal together; the Safe’s owners decide whether to approve it.

Safu keeps those decisions separate. The proposal contains the complete transaction, and owner signatures commit to that exact payload. The Safe checks its current owners, threshold, and nonce before it executes.

## One transaction, from review to execution

Transfers, token payments, and batches follow the same flow:

1. **Prepare** the intended actions for a specific Safe and chain.
2. **Review** the recipient, value, and full transaction details.
3. **Approve** with the required owners.
4. **Execute and verify** the result onchain.

The transaction you review is the transaction you authorize. Names and summaries help explain it; they cannot replace the signed payload.

## Coordination without custody

The planned coordinator helps owners find proposals and exchange approvals. It does not become an owner, hold funds, or gain permission to execute outside the Safe’s rules.

Your Safe keeps its address, assets, owners, and threshold. Safu is designed as another way to work with that account, without depending on Safe’s hosted transaction service.

## Current implementation

The first working prototype handles transaction preparation, local owner signing, and direct execution. A browser app and hosted coordination are next; they will share the same transaction core.

See the [roadmap](/roadmap/) for what works today and what is still being built, or read about the [security model](/security/).
