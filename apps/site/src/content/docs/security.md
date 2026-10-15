---
title: Security & recovery
description: Verify the payload, preserve the Safe’s authority, and plan for the coordinator to disappear.
slug: security
---

## Current posture

Safu is an early prototype. No audit, hardware-device acceptance, production transaction execution, or independent recovery proof is claimed by this website. The transaction preview on the homepage is an illustration.

Use disposable local keys and synthetic fixtures during development. Local execution demonstrates behavior under that fixture; it does not establish safety for a production account or a different Safe deployment.

## Review the exact transaction

Check the chain ID, Safe address, nonce, recipient, value, operation, calldata, and every gas/refund field. Verify the canonical hash against the intended Safe contract. Names, labels, summaries, simulation traces, and agent-written descriptions are supporting context, not authority.

Recheck current owners and threshold at execution time. A signature from an address that is no longer an owner cannot be treated as current quorum. A successful outer transaction receipt must be interpreted together with Safe execution events; an inner call can fail.

## Signing behavior

A signing rejection must remain a rejection. Never silently retry through another signing method after a user declines, a device locks, a request times out, or transport fails.

Planned passkey work must distinguish WebAuthn assertions from raw P-256 signatures. Their signed messages and verification paths differ. Precompile availability by itself does not prove compatibility with a physical authenticator or Safe owner adapter.

## Recovery must survive the domain

A browser passkey is tied to its relying-party identity. Independent recovery owners and threshold policy must be designed before enrollment, then exercised with `safu.biz` unavailable.

The current CLI exports canonical proposal JSON and owner-signature arrays for the local EOA workflow. Hosted proposal/assertion reconstruction, browser credential export where supported, and recovery without Safu’s domain still require implementation and end-to-end proof. Do not assume browser credentials alone provide domain-independent recovery.

## Reporting a vulnerability

While the repository is private, report issues directly to the maintainer through the existing private collaboration channel. Public release must establish and verify a private security-reporting route before advertising one. Do not publish keys, signatures tied to pending production actions, or sensitive account information in public issues.
