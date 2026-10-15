# Website state

As of 15 October 2026:

- Static Astro marketing page and seven documentation pages implemented.
- Zero client JavaScript; no wallet integration, analytics, cookies, or backend.
- Marketing and docs split into independent static Workers asset outputs.
- MIT first-party license, pinned tool versions, frozen pnpm lockfile, public-safe
  contribution/security guidance, read-only CI, and ignored generated state.
- Personal-site engineering lessons written from current source inspection.

## Local evidence

Passed `pnpm check` (zero errors/warnings/hints), `pnpm lint`,
`pnpm format:check`, `pnpm build`, and `pnpm verify` (eight HTML pages, canonical
origins, all local links/assets, and zero scripts).

Both Cloudflare target folders passed `pnpm exec cf build --mode prod` and
`pnpm exec cf deploy --dry-run --mode prod`. These uploaded nothing.

Local `cf dev` HTTP probes passed for every final output route, security headers,
immutable CSS, and 404 handling. Astro local routes `/` and `/docs/security/`
also returned HTTP 200.

Headless Chromium screenshots at 390px and 1280px passed for marketing, docs
overview, security, and engineering lessons. Checked screenshots visually; no
horizontal overflow or browser errors. Keyboard skip links reached the main
content. This is targeted visual/keyboard QA, not a full accessibility audit.

## Remaining gates

- Review and initial commit/push; remote CI result.
- Verify personal Cloudflare account and zone; deploy the two explicit targets.
- Production hostname, canonical URL, header, asset, and browser readback.
- Update quickstart with exact implementation commands after the combined CLI
  and local-chain demo have passed; current docs intentionally avoid guessed flags.
- Before public release, enable and verify private vulnerability reporting.

The app hostname is untouched. Passkeys, hosted coordination, device proof,
independent recovery, and production Safe execution remain implementation gates
outside this website’s scope.
