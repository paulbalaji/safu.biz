---
title: Architecture & authority
description: A shared transaction core with thin clients. Coordination never grants signing authority.
slug: architecture
---

## Shared transaction core

`packages/core` owns proposal schemas, validation, transaction hashing, and signature encoding. The CLI and future HTTP/browser clients consume the same implementation. Parsing external data is a boundary operation; downstream clients should not reinterpret transaction fields independently.

A versioned proposal carries the chain ID, Safe address, all Safe transaction fields, and the canonical Safe transaction hash. Display labels and decoded descriptions are untrusted annotations. They cannot replace the payload or its hash.

## CLI first

The CLI is the first consumer. It makes transaction construction and refusal behavior reproducible before introducing sessions, hosted persistence, browser state, or deployment infrastructure.

Preparation, signing, submission, and verification remain separate actions. A transaction may be prepared by an agent without authorizing that agent to sign. Submission can be performed by an executor once owner approval satisfies the current Safe rules.

## Future coordination

The hosted coordinator is planned as a convenience layer for proposal discovery, review, and signature exchange. It has no Safe owner or module authority. Any eventual index should be reconstructible from its canonical publication data, with explicit provenance and freshness.

Indexed state and simulations can help review. Execution must read the current chain, nonce, owners, and threshold, then verify the exact proposal and signatures. A cached “ready” indicator is never authorization.

## Independent hosting

- `safu.biz`: static marketing website.
- `docs.safu.biz`: static documentation.
- `app.safu.biz`: reserved for the planned application.

The website uses Astro-generated static assets on Cloudflare Workers. Two deployment targets keep documentation routes and the marketing root independent. No application credentials, database, wallet integration, or signing code is shipped by this website.

The single `paulbalaji/safu.biz` monorepo contains `apps/site`, `apps/cli`, `packages/core`, and `contracts`, using pnpm/Turbo, TypeScript, and Foundry. A future `apps/app` package will own the browser application when implemented. Storage and background services should be added only when a concrete consumer requires them.
