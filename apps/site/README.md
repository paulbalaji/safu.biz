# Safu website

One static website at `safu.biz`, with four pages:

- `/`: product overview.
- `/architecture/`: transaction flow and authority model.
- `/security/`: approval, security, and recovery boundaries.
- `/roadmap/`: current, in-progress, and future features.

There is no separate docs website. Developer instructions live in the repository;
personal engineering lessons stay in the research gist. The browser application
is served at `app.safu.biz`; this workspace serves the product website at `safu.biz`.

## Development

Use the root Node/pnpm pins, then:

```sh
pnpm install --frozen-lockfile
pnpm --filter @safu/site dev
pnpm --filter @safu/site check
pnpm --filter @safu/site lint
pnpm --filter @safu/site format:check
pnpm --filter @safu/site build
pnpm --filter @safu/site verify
```

The build renders committed Astro pages into `dist/`, with no live data
fetches or client JavaScript. Oxfmt covers Astro with `astro: true` and the pinned
`@astrojs/compiler-rs` dependency. Only Astro's checker retains compatible TS6;
the transaction packages use TS7.

## Deployment

The single Worker serves the complete `dist/` tree. The existing internal Worker
name is `safu-marketing`. Use personal Cloudflare authentication:

```sh
pnpm deploy
```

For a local Worker preview, use `pnpm --filter @safu/site preview`. Default Worker
mode has no custom domains; explicit `prod` mode binds `safu.biz`. The pinned `cf`
CLI uses `cloudflare.config.ts`; Wrangler supplies its static-assets build backend.
Depot CI checks source without Cloudflare or wallet credentials. Publication is
an explicit operator step, followed by live page and asset verification.
