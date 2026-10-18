# Execution extensions in Settings

Settings observes the transaction guard, fallback handler and first sixteen
enabled modules for the selected Safe. Observed empty values, unavailable fields
and a page with further modules are distinct states. Details remain collapsed
until requested. These observations cannot establish transaction authorization.

The separate `GET /api/safe-extensions` endpoint accepts exactly one `chainId`,
`address` and supported `version`. It uses the configured chain provider and
existing RPC admission limits, a five-second deadline and a 4 KiB JSON response
bound. Unknown or duplicate query parameters are refused.

The shared core checks chain identity, reads a latest header and `VERSION()`,
then reads the guard slot, fallback slot and module page with at most three
requests in flight. A final header at the same numeric height must match the
initial hash before any field observations are returned. The complete operation
uses at most seven RPC requests, without retries. Each module response is limited
to 608 bytes and must have canonical ABI encoding, unique nonzero entries and
the release-specific cursor semantics. A continuation requires sixteen entries;
Safe 1.3 returns the first omitted module, while later releases return the last
displayed module.

These are numeric-height reads bracketed by matching headers. Individual fields
are not bound to an EIP-1898 block hash, and the reported version does not attest
runtime identity. Safe 1.4 observations do not change execution support or its
runtime refusal. No observation enters the Safe authorization snapshot, signing,
simulation or execution preparation.

The app starts this check only in visible, idle Settings. Leaving Settings,
hiding the tab or opening wallet, transaction, receive or Safe pickers aborts
pending work. Late responses cannot replace a different Safe or a newer read.
A completed attempt is not repeated when a picker closes; explicit Refresh
requests another observation. A failed refresh preserves the previous observation
and labels it accordingly. Opening Overview does not request these fields.
If the reported version differs from the loaded account, Settings withholds
extension values and asks the user to reload the account state.

After `pnpm build`, run `pnpm app:safe-extensions` for Chromium/WebKit checks at
390 and 1280 pixels. `pnpm safe:extensions /tmp/safu-extensions.json` uses pinned
Foundry 1.5.0 and disposable loopback Anvil state to check all eight Safe/SafeL2
fixtures, empty and configured controls, sixteen-module completion and
seventeen-module continuation. It uses public test keys and shuts down its owned
chain. Neither command sends a public-chain transaction.
