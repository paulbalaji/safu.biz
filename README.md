# Safu website

The independent marketing and documentation website for Safu, a transaction
coordinator for Safe accounts. The implementation lives in the separate
`paulbalaji/safu` repository.

- `safu.biz`: marketing.
- `docs.safu.biz`: documentation.
- `app.safu.biz`: reserved for the application; this repository does not own it.

The repositories start private and are prepared for public release. First-party
code is MIT licensed. No audit, production signing, physical-device acceptance,
or recovery proof is implied by this website.

## Development

```sh
nvm use
pnpm install --frozen-lockfile
pnpm dev
```

Local development routes: `/` and `/docs/`. For the final split routes, use
`pnpm preview` (marketing on port 8789) or `pnpm preview:docs` (docs on port 8788).

```sh
pnpm check
pnpm lint
pnpm format:check
pnpm build
pnpm verify
```

Astro renders committed content without live network data. The build splits into
ignored `.output/marketing/` and `.output/docs/` asset directories, each with shared
hashed assets and security headers. No client JavaScript, cookies, analytics, or
backend is needed.

## Cloudflare

The pinned `cf` CLI uses `cloudflare.config.ts` in each deploy folder; the pinned
Wrangler package supplies only the static-assets build backend. `cf` and Wrangler
have separate login stores; the scripts use `cf`.

After the build, validate the targets without publishing:

```sh
cd deploy/marketing
pnpm exec cf build --mode prod
pnpm exec cf deploy --dry-run --mode prod
```

Repeat in `deploy/docs`. Default builds use route-less preview Workers. Only
explicit `prod` mode configures the custom domains. Deployment commands publish
resources and require the correct personal Cloudflare account:

```sh
pnpm deploy:marketing
pnpm deploy:docs
```

CI verifies pull requests and pushes without Cloudflare credentials. Deployment
is explicit; no production secrets reach untrusted PRs. Read
[docs/STATE.md](docs/STATE.md) for verification status.

## Contributions

Read [AGENTS.md](AGENTS.md), keep feature claims tied to current evidence, use
synthetic examples, and preserve public-safe history. Website content is under
`src/content/docs/`; the landing page is `src/pages/index.astro`.
