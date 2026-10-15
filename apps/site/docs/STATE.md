# Website state

As of 15 October 2026, the website package is under `apps/site` in the single
`paulbalaji/safu.biz` monorepo. The root owns shared configuration and CI.

The website source and deployment targets were rechecked after the package move:

- Static Astro marketing page and six documentation pages implemented.
- Zero client JavaScript; no wallet integration, analytics, cookies, or backend.
- Marketing and docs split into independent static Workers asset outputs.
- MIT first-party license, pinned tool versions, frozen pnpm lockfile, public-safe
  contribution/security guidance, read-only Depot CI configuration, and ignored generated state.
- Product documentation excludes personal-site engineering notes; those remain in the research gist.
- Oxfmt covers all five Astro source files with `astro: true` and the pinned
  `@astrojs/compiler-rs` dependency; separate Prettier tooling was removed.
  Astro diagnostics retain the compatible package-local TypeScript 6.

## Local evidence

Passed `pnpm --filter @safu/site check` (zero errors/warnings/hints),
`pnpm --filter @safu/site lint`, `pnpm --filter @safu/site format:check`,
`pnpm --filter @safu/site build`, and `pnpm --filter @safu/site verify`
(seven HTML pages, canonical origins, all local links/assets, and zero scripts).

Both Cloudflare target folders passed `pnpm exec cf build --mode prod` and
`pnpm exec cf deploy --dry-run --mode prod`. These uploaded nothing.

Local `cf dev` HTTP probes passed for every final output route, security headers,
immutable CSS, and 404 handling. Astro local routes `/` and `/docs/security/`
also returned HTTP 200.

Headless Chromium screenshots at 390px and 1280px passed for every marketing
and documentation route. Checked representative screenshots visually; no
horizontal overflow or browser errors. Keyboard skip links reached the main
content. This is targeted visual/keyboard QA, not a full accessibility audit.

## Deployed website evidence

Both production targets were published in the personal Cloudflare account on
15 October 2026; the configured custom-domain triggers registered successfully:

- Marketing: https://safu-marketing.pbio.workers.dev — version
  `ada8b6d8-1876-40d4-a5c0-6bfbfd762da7`.
- Docs: https://safu-docs.pbio.workers.dev — version
  `409fe78f-1459-4988-ae08-072fa3ce037f`.

Live Worker HTML matched the built output byte for byte on all eight routes.
Referenced assets, immutable CSS caching, security headers, and 404 responses
passed live probes. Live Chromium rendering, narrow/desktop overflow, and
keyboard-focus checks passed for marketing, docs, and quickstart at 390px/1280px.
The native Oxfmt migration did not change the rendered HTML. Local preview
servers were stopped after verification.

The registrar nameserver change was saved on 15 October 2026. Canonical domains
were still awaiting delegation propagation and Cloudflare zone activation at the
last check. Links and canonical
URLs intentionally point to safu.biz/docs.safu.biz; direct Worker URLs are useful
for deployment inspection until the hostnames activate.

## Remaining gates

- Bootstrap source is pushed; both Depot checks passed at `a8cda8c` (see root CI docs).
- Production hostname, canonical URL, header, asset, and browser readback.
- Before public release, enable and verify private vulnerability reporting.

The app hostname is untouched. Passkeys, hosted coordination, device proof,
independent recovery, and production Safe execution remain implementation gates
outside this website’s scope.
