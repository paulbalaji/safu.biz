# Working on the Safu website

Safu is Paul Balaji’s independent personal project. Keep this repository ready for
public release from the first commit. First-party code is MIT licensed. Preserve
third-party licenses and provenance.

- This package owns the four product pages at safu.biz: overview, architecture,
  security, and roadmap. Keep developer/contributor instructions and personal
  engineering notes off the website. app.safu.biz belongs to the app and service workspace.
- Use personal accounts and public dependencies only. Never copy private company
  links, credentials, operational data, handoffs, or AI transcripts into Git.
- Use Node from the root .nvmrc and pnpm from the root packageManager. Pin dependency versions and
  preserve the frozen lockfile during CI.
- Prefer static Astro components and committed Markdown. Add client JavaScript,
  integrations, persistence, and packages only for a concrete visitor need.
- Use plain page titles and copy. Avoid dash-separated titles, slogans, and
  developer/contributor content on product pages. Keep public branding standalone; do not add a personal project credit.
- State the project goal clearly: remove reliance on Safe Transaction Service and
  move more proposal and approval coordination onchain. Keep planned onchain
  publication distinct from the current local CLI.
- Keep the website about the mission, design, and major milestones. Avoid code-level
  progress reports, tool versions, CLI command lists, test counts, or other copy
  that needs updating with routine repository changes.
- Show supported Safe contract versions and whether an OpenZeppelin contract is
  actually used. Contract compatibility is explicitly requested product information.
- Keep planned capabilities visibly distinct from verified behavior. No invented
  audits, testimonials, stats, device compatibility, or production-readiness claims.
- Publish the complete dist asset tree. Keep generated output,
  local state, secrets, and screenshots ignored.
- Reuse the shared type/spacing tokens and product hero/title classes. Keep
  diagram brackets and captions on the same grid tracks as their cards.
- Check mobile layout, semantic structure, contrast, focus, reduced motion, and
  links after meaningful presentation changes.
- Run check, lint, format:check, build, and verify. Cloudflare dry-run/build is local
  verification; deployment and live readback are separate gates.
- Use Conventional Commits. Review the final diff and preserve unrelated edits.
- Use the personal Depot CI project; do not add GitHub Actions workflows.
- Deployment credentials must never reach untrusted pull-request checks. Use the
  personal cf CLI account, not company infrastructure.

Read this package’s README.md and docs/STATE.md plus the root implementation
state before claiming commands or milestones work. Run package scripts through
`pnpm --filter @safu/site`; keep shared manifests and lockfiles under root ownership.
