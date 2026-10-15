---
title: Develop the website
description: A small static Astro project, with explicit outputs and two independent Cloudflare targets.
slug: development
---

## Local setup

```sh
git clone git@github.com:paulbalaji/safu.biz.git
cd safu.biz
nvm use
pnpm install --frozen-lockfile
pnpm dev
```

The repositories are private during initial development. Node and pnpm versions are pinned. Local Astro development exposes the marketing root at `/` and documentation at `/docs/`.

## Required checks

```sh
pnpm check
pnpm lint
pnpm format:check
pnpm build
pnpm verify
```

`pnpm build` renders all pages, then splits them into `.output/marketing/` and `.output/docs/`. Shared hashed assets are copied into both targets. `pnpm verify` checks local output, links, canonical URLs, and the absence of client JavaScript. Generated outputs remain ignored.

Production documentation links use `https://docs.safu.biz/` and root-relative documentation routes. Local development uses `/docs/`. Run a local Cloudflare preview for a target when verifying the final split routes.

## Deployment

The pinned `cf` CLI owns authentication and deployment; the pinned Wrangler package is only its static-assets build backend. Each target has a `cloudflare.config.ts` and `wrangler.config.ts`. Only explicit `--mode prod` owns the intended custom domain.

```sh
pnpm deploy:marketing
pnpm deploy:docs
```

These commands publish resources. Confirm the personal account and zone before first deployment. The application hostname is not configured by this repository.

Pull-request CI has read-only repository access and no deployment secrets. Production publication is an explicit operator step for now. If deployment automation is added, keep credentials in a protected environment and exclude untrusted PR code from the deployment job.

## Writing and AI contributions

Keep claims tied to evidence. A planned feature belongs in supported scope with its remaining gates, not in a present-tense marketing claim. Use synthetic transactions and public upstream references. Keep private handoffs, company data, generated output, credentials, and AI transcripts out of Git.

Use Conventional Commits. Make small changes, run the checks, inspect the built pages, and review the final diff. Low-risk copy/layout changes can use a short production feedback loop. Signing, authorization, recovery, and contract changes require their own focused review and behavioral verification.

## Why this shape

Static Astro output keeps the website independent of the application runtime. The site builds from committed Markdown and components without live data fetching. Two small asset-only Workers avoid request-time hostname rewrites, databases, and duplicated content sources.

A single-package website does not need Turbo. The implementation monorepo can use it where package dependencies and task caching have an actual consumer. See [lessons from the personal site](../engineering/personal-site-lessons/) for the operational choices behind this setup.
