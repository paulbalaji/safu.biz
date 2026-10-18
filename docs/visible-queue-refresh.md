# Automatic queue freshness

This milestone shipped in [PR #84](https://github.com/paulbalaji/safu.biz/pull/84).
All seven PR and exact-main checks passed; the verified production rollout is
recorded in [STATE](STATE.md).
Initial import and continuation already run automatically. Previously, any retained
page suppressed another automatic import of that kind, so returning to an account
could show an old pending queue indefinitely.

## Behavior

On entering a saved Safe's Overview or Queue, and on returning either view to the
foreground, refresh pending page zero when its Safu-assigned retrieval time is
at least fifteen minutes old. A fresh visit makes no refresh request. This first
slice has no timer and does not refresh every saved Safe.

Missing-category initial imports take priority. Exclude History, transaction
details, Review, other account sections, hidden documents, active dialogs, busy
wallet/application operations and unreadable or unsaved account state. Navigation,
hiding, account changes and storage resets abort avoidable work and fence late
results. Imported timestamps do not establish current nonce or signing readiness.

The existing private import job is an immutable ten-minute capture. Reading a
newer cached pending page can reuse it without another upstream request. A stale
job cannot refresh itself. A separate capability-bound, pending-page-zero-only
job uses the existing admission and source-start limits, preserving the normal
job and its explanations. The ephemeral job is deleted after acquisition or
cancellation. A normal refresh spends one upstream request; only the existing
bounded recovery from an actual interrupted Durable Object may spend a second.
Do not reopen the legacy direct-import route in a jobs-enabled deployment.

## Storage and failure rules

- Use a per-account Web Lock to coordinate cooperating tabs. Recheck freshness
  while holding it, then fence commit against the original generation, account
  epoch and exact pending-page-zero serialization.
- Replace only pending page zero, only with a strictly newer fully parsed `ok`
  page with no rejected rows. Preserve all history, continuation pages, checked
  files, signatures, submission evidence and other accounts.
- Unavailable, rate-limited, unauthorized, unsupported, rejected or partial
  results retain the old successful page. Record only bounded cooldown metadata
  in the existing scope record when needed to suppress repeated cross-tab
  failures. Future or corrupt clocks grant no freshness.
- An empty successful source page means no proposals in that imported window.
  It does not prove no pending transactions or cancellation. Keep partial source
  coverage explicit without a routine explanatory panel.
- Preserve transient-result/download recovery if a useful result cannot be
  persisted. Never silently overwrite a peer's newer same-generation page.

## Qualification

Test the exact freshness edge, future clocks, fresh request-free visits,
same-generation page replacement, remove/re-add and reset races, partial/failure
preservation, two-tab coalescing, bounded source retries, job deletion and normal
job preservation. Chromium and WebKit must cover held navigation/hiding, excluded
routes, rate-limit cooldown and Review/approval-file isolation with exact request
and wallet ledgers. Existing activity budgets remain intact.

Periodic polling and cross-device coalescing need a separate measured provider
budget. [Safe's authentication documentation](https://docs.safe.global/core-api/how-to-use-api-keys),
checked 2026-10-17, lists unauthenticated exploration limits of two requests per
second and 5,000 per month. A continuously open fifteen-minute poll alone would
spend about 2,880 monthly requests before initial imports or additional Safes.
The authenticated deployment's actual account quota must inform any broader
cadence; introducing more API keys does not increase an
[account-level quota](https://docs.safe.global/core-api/api-authentication).
