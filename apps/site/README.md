# Safu website

The independent marketing and documentation website for Safu, a transaction
coordinator for Safe accounts. This package lives in the single
`paulbalaji/safu.biz` monorepo alongside the transaction core, CLI, and contracts.

- `safu.biz`: marketing.
- `docs.safu.biz`: documentation.
- `app.safu.biz`: reserved for the application; this website package does not own it.

The repository starts private and is prepared for public release. First-party
code is MIT licensed. No audit, production signing, physical-device acceptance,
or recovery proof is implied by this website.

## Development

```sh
nvm use
pnpm install --frozen-lockfile
pnpm --filter @safu/site dev
```

Local development routes: `/` and `/docs/`. For the final split routes, use
`pnpm --filter @safu/site preview` (marketing on port 8789) or `pnpm --filter @safu/site preview:docs` (docs on port 8788).

```sh
pnpm --filter @safu/site check
pnpm --filter @safu/site lint
pnpm --filter @safu/site format:check
pnpm --filter @safu/site build
pnpm --filter @safu/site verify
```

Astro renders committed content without live network data. The build splits into
ignored `apps/site/.output/marketing/` and `apps/site/.output/docs/` asset directories, each with shared
hashed assets and security headers. No client JavaScript, cookies, analytics, or
backend is needed.

Oxfmt formats all website source, including Astro via the explicit
`@astrojs/compiler-rs` dependency and `astro: true` configuration. Oxlint checks
the supported source syntax; Astro diagnostics cover the components. The site
retains TypeScript 6 for `astro check` compatibility while the transaction
packages use the root TypeScript 7 toolchain.

## Cloudflare

The pinned `cf` CLI uses `cloudflare.config.ts` in each deploy folder; the pinned
Wrangler package supplies only the static-assets build backend. `cf` and Wrangler
have separate login stores; the scripts use `cf`.

After the build, validate the targets without publishing:

```sh
cd apps/site/deploy/marketing
pnpm exec cf build --mode prod
pnpm exec cf deploy --dry-run --mode prod
```

Repeat in `apps/site/deploy/docs`. Default builds use route-less preview Workers. Only
explicit `prod` mode configures the custom domains. Deployment commands publish
resources and require the correct personal Cloudflare account:

```sh
pnpm --filter @safu/site deploy:marketing
pnpm --filter @safu/site deploy:docs
```

Depot CI verifies the monorepo without Cloudflare credentials; GitHub Actions
is not used. Deployment
is explicit; no production secrets reach untrusted PRs. Read the root implementation state and
[website state](docs/STATE.md) for verification status.

## Contributions

Read [AGENTS.md](AGENTS.md), keep feature claims tied to current evidence, use
synthetic examples, and preserve public-safe history. Website content is under
`src/content/docs/`; the landing page is `src/pages/index.astro`.
