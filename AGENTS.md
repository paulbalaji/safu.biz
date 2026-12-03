# Working on Safu

Safu coordinates transactions for existing Safe accounts. This monorepo owns the
core, CLI, contracts, static site, docs, browser app, and read-only service. Use
public dependencies and synthetic fixtures. Keep self-hosted service credentials
in server-side secrets.

## Workspace and cleanup

- Reuse the current checkout and its installed dependencies. Use a single
  checkout for routine work. Give agents
  disjoint write sets and keep Git operations and shared manifests under one owner.
- Apply the same single-checkout, ownership and cleanup rules in cloud development
  sessions.
- If isolation genuinely requires a temporary worktree, record its path, branch
  and owner. Remove it when merged, abandoned or no longer needed, before handing
  off the task. Preserve uncommitted, untracked and ignored work and recovery refs
  before removal; use Git worktree commands and verify the final registration list.
- Put task-owned scratch, upstream references and temporary installs in one ignored
  `tmp/` campaign directory with explicit teardown. Clean them after their consumers
  stop, including on failure. Do not accumulate sibling folders, old browser homes,
  duplicate dependency installs or every historical screenshot/log.
- If an existing consumer requires report output outside the repository, use one
  owned OS-temp campaign with the same success/failure teardown. Preserve that
  consumer's output-boundary guard; do not weaken it to fit the workspace layout.
- Before every handoff, check worktrees and task-owned artifacts and remove the
  ones no longer required. Keep only useful active evidence and compact recovery
  data; preserve source and shared tools/stores. Do not expand a Safu cleanup into
  unrelated projects. Cleanup is part of completion, not a separate future task.

## Scope and authority

- First-party code is MIT licensed. Preserve third-party licenses and provenance.
- Keep the repository ready for public release from the first commit. Use local
  test keys, synthetic fixtures, and public upstream dependencies only.
- Share transaction validation, hashing, and signature encoding through
  `packages/core`. CLI, HTTP, and web clients must use that implementation.
- The coordinator has no Safe owner/module authority. Proposal creation, signing,
  transaction submission, and outcome verification are distinct operations.
- Verify every transaction field, chain, Safe address, nonce, and current quorum.
  Simulation or indexed/cached state cannot authorize execution.
- Never silently retry rejected signing requests with another signing method.
- Preserve source evidence. Treat descriptions and decoded intent as untrusted.

## Implementation

- Use Node from `.nvmrc` and pnpm from `packageManager`. Use pnpm for installs.
- Prefer the smallest change with an actual consumer. Avoid compatibility wrappers,
  duplicate persistence, speculative packages, and unexplained fallbacks.
- Parse unknown external data at boundaries using the shared schemas. Avoid `any`,
  double casts, non-null assertions, and swallowed errors.
- Pin contract dependencies and tools. Keep upstream dependencies pristine; keep
  necessary local changes explicit. Do not regenerate lockfiles during normal CI.
- Bound RPC work, queued tasks, payload sizes, and caches. Keep provider/block
  contexts separate. A timeout must stop avoidable queued work.
- Treat security and performance as design and review criteria for every feature.
  Identify affected trust boundaries and abuse paths, preserve resource budgets,
  and validate relevant latency, CPU, RPC, storage and browser costs with evidence.
- Keep generated outputs, secrets, local chain state, and AI transcripts out of Git.
- Run CI from `.github/workflows/` on standard GitHub-hosted runners. Keep action
  versions pinned to commit SHAs and workflow permissions read-only.

## Verification and delivery

- Run focused behavior/refusal tests plus the required type, lint, format, and build
  checks. Contract changes need Foundry checks and affected execution fixtures.
- Hashing and serialization tests should check roundtrips or independent contract
  oracles. A test that restates implementation is insufficient.
- Quality findings and policy changes must be compared with the merge base. Never
  hide new findings by refreshing a baseline, reducing scope, or disabling checks.
- Use Conventional Commits. Preserve unrelated work and review the final diff.
- When using parallel agents, assign disjoint write sets, keep shared manifests and
  lockfiles under one owner, and integrate/test the final tree.
- For UI changes, iterate through implementation, fresh built screenshots,
  independent visual and interaction review, and fixes before delivery. Review
  populated desktop and narrow states; passing geometry alone is not visual
  approval. Keep concrete findings open until fixed or explicitly scoped out,
  and identify the next weak flow without waiting for user screenshots.
- Keep local tests, CI, review, merge, deployment, activation, device tests, and live
  transaction proof distinct. Record only evidence that actually exists.
- Untrusted PR checks must run with local fixtures and read-only permissions.

Read `README.md` for supported commands and `docs/STATE.md` for the current
implementation and remaining gates. Do not copy private handoff documents into
the repository; public documentation must stand alone.
