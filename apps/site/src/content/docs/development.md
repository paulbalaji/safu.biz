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
pnpm --filter @safu/site dev
```

The monorepo is private during initial development. Node and pnpm versions are pinned. Local Astro development exposes the marketing root at `/` and documentation at `/docs/`.

## Required checks

```sh
pnpm --filter @safu/site check
pnpm --filter @safu/site lint
pnpm --filter @safu/site format:check
pnpm --filter @safu/site build
pnpm --filter @safu/site verify
```

The site’s `build` script renders all pages, then splits them into `apps/site/.output/marketing/` and `apps/site/.output/docs/`. Shared hashed assets are copied into both targets. The site’s `verify` script checks local output, links, canonical URLs, and the absence of client JavaScript. Generated outputs remain ignored.

Production documentation links use `https://docs.safu.biz/` and root-relative documentation routes. Local development uses `/docs/`. Run a local Cloudflare preview for a target when verifying the final split routes.

## Deployment

The pinned `cf` CLI owns authentication and deployment; the pinned Wrangler package is only its static-assets build backend. Each target has a `cloudflare.config.ts` and `wrangler.config.ts`. Only explicit `--mode prod` owns the intended custom domain.

```sh
pnpm --filter @safu/site deploy:marketing
pnpm --filter @safu/site deploy:docs
```

These commands publish resources. Confirm the personal account and zone before first deployment. The website package does not configure the application hostname.

Depot CI runs the monorepo’s checks in the personal project. GitHub Actions is not used. Pull-request checks have read-only repository access and no deployment secrets. Production publication is an explicit operator step for now. If deployment automation is added, keep credentials in a protected environment and exclude untrusted PR code from the deployment job.

## Writing and AI contributions

Keep claims tied to evidence. A planned feature belongs in supported scope with its remaining gates, not in a present-tense marketing claim. Use synthetic transactions and public upstream references. Keep private handoffs, company data, generated output, credentials, and AI transcripts out of Git.

Use Conventional Commits. Make small changes, run the checks, inspect the built pages, and review the final diff. Low-risk copy/layout changes can use a short production feedback loop. Signing, authorization, recovery, and contract changes require their own focused review and behavioral verification.

## Why this shape

Static Astro output keeps the website independent of the application runtime. The site builds from committed Markdown and components without live data fetching. Two small asset-only Workers avoid request-time hostname rewrites, databases, and duplicated content sources.

The website is one package inside the pnpm/Turbo monorepo. It has its own Astro checks and formatter, while the root owns workspace configuration, the shared lockfile, and dependency-aware tasks. It remains independent of the application runtime. See [lessons from the personal site](../engineering/personal-site-lessons/) for the operational choices behind this setup.
