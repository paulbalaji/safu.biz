---
title: Lessons from the personal site
description: Operational habits from a real Astro and Cloudflare site, applied to a smaller and more sensitive project.
slug: engineering/personal-site-lessons
---

These lessons come from building and operating Paul’s personal site, `pbio.xyz`, with Astro and Cloudflare. They were checked against its development runbook, deployment scripts, artifact checks, smoke probes, and bounded reconciliation worker on 15 October 2026. Safu should reuse the operational lessons; it does not need the site’s photography or Tracker machinery.

## Build from committed inputs

The personal site’s Tracker uses committed entries and a saved metadata snapshot. Development and production builds do not call live content providers. Refreshing external metadata is a separate workflow that changes a reviewable artifact.

For Safu, unit tests, docs, and standard builds should use committed synthetic fixtures and pinned contract dependencies. Live RPC probes are explicit integration evidence, with chain/provider/block context recorded. A flaky external service must not decide whether a basic build is reproducible.

## Make generated artifacts explicit

The personal site separates authored configuration, generated manifests, upload queues, and remote objects. A dedicated check rejects tracked build output and generated data that do not belong in Git.

For Safu, define which proposal envelopes, schemas, contract locks, and synthetic fixtures are canonical. Keep contract build artifacts, local chain state, signatures from real accounts, screenshots, and AI transcripts out of history. Generate deployment output once, validate it, and deploy the same output. Add artifact checks around actual generated paths rather than a speculative framework.

## Let authorization decide cache policy

The personal site’s protected media checks access before serving cached derivatives. Protected responses use `private, no-store`; a previous public cached object must not bypass a current access decision.

Safu’s future private proposals and authenticated responses need the same boundary. Cache public immutable assets freely. Scope RPC caches by provider, chain, and block context. Never reuse cached ownership, nonce, or threshold as execution authority. This static marketing/docs site needs no private-data cache or application credentials.

## Keep HTML and immutable assets coherent

The site uses content-addressed assets and isolated HTML caching per Worker version. Deployment probes wait for current pages and confirm that their referenced assets exist. Edge activation can temporarily serve different versions, so one HTTP 200 is insufficient.

Safu’s website copies every referenced hashed asset into both marketing and documentation outputs. Production probes should check real page content, canonical URLs, CSS, and all referenced assets. If the future application has cached HTML or a service worker, its version policy must be explicit before signing flows depend on it.

## Bound background repair

The personal site’s reconciliation worker caps concurrent work, images per run, source scans, and generated variants, and persists progress. Repair is a bounded backstop, while the publish path prepares required assets up front.

Safu index repair and provider retries should have concurrency limits, request deadlines, payload limits, durable progress, and a finite work budget. An aborted request should stop avoidable queued work. A repair loop must not hide incomplete or stale evidence from the operator.

## Deploy dependencies before their consumers

The site deploys its image Worker allowlist before exposing new content that depends on it. Updating only the frontend can create a page whose referenced objects are rejected by an older worker.

For Safu, list every affected deployment and order compatible schema/service changes before their clients. Confirm each target’s deployed version. The two static website targets are independent today; publishing both still requires verifying both. Future app/API/indexer releases need a concrete compatibility and rollback plan only when those services exist.

## Probe the real production surface

The personal site distinguishes an origin response from a Cloudflare bot challenge. A challenge is reported as blocked or unverified, never as a successful content check. Readiness, deployment success, and browser-visible behavior are different evidence.

Safu’s rollout checks should establish source/version lineage, named endpoint behavior, and rendered assets. For execution, add transaction receipt, Safe execution event, and destination effect checks. A healthy website or green CI cannot prove a transaction succeeded.

## Own deployment credentials and shorten the right loop

The site uses personal Cloudflare resources. Read-only checks are separate from secret-bearing production deployment. Generated outputs and local credentials stay outside Git.

Use that same ownership boundary for Safu. Production credentials belong to personal project environments and must never run with untrusted pull-request code. The marketing site can ship small copy/layout fixes through a short feedback loop. Contract, signing, passkey, authorization, and recovery changes need focused negative tests and independent review before rollout; the site’s low-risk iteration posture does not transfer to custody-sensitive behavior.

## Choose tools for the work that exists

Astro is a useful default for content and documentation because it produces static HTML without requiring client JavaScript. The `cf` CLI centralizes personal Cloudflare operations; pin it and its build tools because its programmatic configuration is still beta. Oxlint and Oxfmt keep routine checks quick.

The website is a single Astro package inside the Safu pnpm/Turbo monorepo. Turbo handles real dependency-aware tasks across the transaction core, CLI, contracts, and site; the site does not need a separate task orchestration layer. Add D1, R2, Queues, server rendering, and analytics only when a current feature requires them. Shared billing is not a reason to share company infrastructure, secrets, or runtime authority.

## Further reading

- [Astro’s deployment guide](https://docs.astro.build/en/guides/deploy/cloudflare/)
- [Cloudflare CLI project configuration](https://developers.cloudflare.com/cf/projects/cloudflare-config/)
- [Workers Static Assets](https://developers.cloudflare.com/workers/static-assets/)
