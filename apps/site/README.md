# Safu website

[safu.pbio.xyz](https://safu.pbio.xyz/) hosts a static retirement note and a
link to the source. The former product pages and hosted app are offline.

Developer instructions live in the repository. See the [root README](../../README.md)
to run the browser app locally.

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

Serve the complete `dist/` tree on any static host. For a local Worker preview,
use `pnpm --filter @safu/site preview`. The production Worker
serves only the retirement page and its assets on `safu.pbio.xyz`. Run
`pnpm --filter @safu/site deploy` with Cloudflare access to publish it.
GitHub Actions builds and verifies the site locally.
