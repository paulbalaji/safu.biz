# Safu

Independent transaction coordination for Safe accounts. Agents propose, owners
approve, and the Safe enforces its current authorization rules.

This is the single monorepo for the transaction core, CLI, contracts, marketing
website, browser app, read-only service, and documentation. It is a personal project, private during early
development and prepared for public release. First-party code is MIT licensed.

## Run the prototype

Install Git, Node from `.nvmrc`, and Foundry **1.5.0** (`forge` and `anvil` must be
on `PATH`). Use the exact pnpm version in `package.json`.

Use `~/work/safu` as the working checkout. Clone only for initial setup; routine
work and parallel agents reuse this directory. Temporary worktrees and generated
campaign artifacts must be cleaned up when their task ends; see
[workspace and cleanup rules](AGENTS.md#workspace-and-cleanup).
An authorized cloud session uses its provided repository checkout instead of this
local path; see [cloud continuation](docs/WORKLIST.md#fresh-cloud-session).

```sh
git clone git@github.com:paulbalaji/safu.biz.git ~/work/safu
cd ~/work/safu
nvm use
npm install --global pnpm@12.16.1
pnpm install --frozen-lockfile
pnpm build
pnpm check
pnpm test
pnpm demo
pnpm safe:versions
pnpm publication:demo
pnpm approval:demo
pnpm history:demo
```

The demo starts an isolated Anvil instance on a free loopback port, deploys the
exact pinned official Safe 1.5.0 singleton and proxy, and creates a 2-of-3
account. It uses the real CLI to propose, sign, simulate, and execute a native
transfer, an ERC-20 transfer, and a MultiSend batch. It checks destination
balances, consumed-nonce refusals, and TypeScript hashes against the deployed
Safe. It prints transaction receipts and gas used, then stops its local chain and
removes temporary files.

It also imports native/token gas-refund proposals into the CLI and checks payments
against onchain events and balances, including successful legacy empty-return
tokens and refusal of funded false-return or malformed one-byte-return tokens.
Direct-EOA cases also cover the zero-address receiver default and native gas-price
capping; payer balances include the transaction fee, even for reverted raw calls.
Direct token calls verify those return bytes without persisting effects. Refused
refunds and an inner failure that still pays a refund are submitted only by the
owned raw oracle, after CLI refusal;
these are not successful CLI executions. Browser refund execution remains disabled.

The demo uses public development accounts. It does not send transactions to a
public network. These keys must never hold real assets.

`safe:versions` builds and exercises all eight Safe/SafeL2 fixtures across
1.3.0, 1.4.0, 1.4.1, and 1.5.0 on another isolated Anvil instance. The six
attested 1.3.0, 1.4.1 and 1.5.0 variants use exact pinned official-runtime
contract/hash/event oracles. The owned fixture installs each official singleton
runtime before initialization and proxy runtime after initialization, then runs
the actual CLI through simulation and execution. The two 1.4.0 variants prove
that CLI simulation and execution refuse before estimation or broadcast, then
use separate compiled contract oracles to retain the full local behavior matrix.
See [fixture provenance](contracts/README.md).

## Local onchain coordination

`pnpm dev:coordination` builds and starts an owned Anvil instance, deploys the
pinned Safe and stateless publishers, and serves the app through a local Worker
with local R2 and SQLite. It prints the local app URL, RPC URL, Safe and publisher
manifest. The chain and storage are temporary and removed when the command stops.

`pnpm coordination:smoke` runs the complete flow automatically in four fresh
browser contexts: publish a proposal and two owner approvals, discard the original
file, restart the Worker, discover and reconstruct the quorum, then execute against
the owned Safe. A fourth context checks partial recovery after 33 unrelated signer
records, without counting them toward quorum or requesting a wallet. Set `SAFU_COORDINATION_REPORT` to an absolute path outside the repo
to retain its report. No public RPC, private key or Cloudflare resource is needed.
See [the local coordination design](docs/local-coordination.md) for limits and
remaining public activation gates.

## CLI

The experimental owned-loopback native reader returns one metadata page from the
existing coordinator API:

```sh
pnpm safu native-list --chain-id 31337 --safe <address> \
  --native-url http://127.0.0.1:8787/ --native-token-env SAFU_NATIVE_TOKEN \
  --nonce-gte 0 --limit 20
```

Set the token in the named environment variable. Output preserves
`coverage: "retained-native-records"`, count, revision and the opaque `next`
cursor. An explicit `--cursor-file` reads a saved continuation JSON object of at
most 2 KiB from a stable regular file; the
command never follows it automatically. Each invocation makes one GET, bounded to
64 KiB and ten seconds. It does not read a signing key, request chain state or
renew retention. Retained entries and confirmation counts do not prove pending
status, current owners, quorum or execution readiness. Production Native/API
routes remain disabled.

The experimental `native-get` command reads one complete retained record by its
canonical Safe transaction hash:

```sh
pnpm safu native-get --chain-id 31337 --safe <address> --safe-tx-hash <hash> \
  --native-url http://127.0.0.1:8787/ --native-token-env SAFU_NATIVE_TOKEN
```

It makes one authenticated owned-loopback GET, bounded to 1 MiB and ten seconds.
Shared Core validates every signed field and the requested identity. Historical
confirmations and any attached execution reference do not establish current
owners, quorum or execution. Missing records cannot prove a preceding write never
committed. No retry, RPC or signing-key access is added; production gates stay off.

```sh
pnpm safu --help
pnpm safu propose --chain-id 31337 --safe <address> --to <address> \
  --value 1000000000000000 --nonce 0 --out proposal.json
pnpm safu inspect --proposal proposal.json --rpc-url http://127.0.0.1:8545
pnpm safu sign --proposal proposal.json --rpc-url http://127.0.0.1:8545 \
  --out owner-signature.json
pnpm safu simulate --proposal proposal.json --signatures signatures.json \
  --rpc-url http://127.0.0.1:8545
pnpm safu execute --proposal proposal.json --signatures signatures.json \
  --rpc-url http://127.0.0.1:8545
```

Signing and submission use `SAFU_PRIVATE_KEY` from the local process environment;
keys are never command-line arguments or sent to a coordination service. The
signature file contains an array of `{ owner, signature }` records. Combine the
arrays exported by the selected owners, or collect and download them through the
browser. Output files from the CLI are created exclusively
with owner-only permissions and are never overwritten.

Proposal, signature and publication-recovery inputs use one regular-file handle,
with a 1 MiB byte limit and strict UTF-8 decoding. Reads stop after at most one
extra byte to detect growth, and detected changes during reading are refused.
Cancellation prevents subsequent reads; an already-running filesystem operation
may still complete. File validation does not establish current Safe authority.

`simulate` and `execute` share block-pinned execution preparation. An optional
`--gas-limit <decimal>` selects a bounded outer gas limit; that exact gas limit
and quoted gas price must return Safe success before submission.

`execute` broadcasts after checking the chain, recognized official proxy and
singleton runtimes, canonical hash, current nonce, owners, threshold, all supplied
signatures, and a successful simulation. After inclusion it rereads the canonical
transaction, receipt and block, then checks the exact payer, Safe, calldata, zero
outer value and version-correct Safe event. It prints an accepted transaction hash
before waiting for inclusion. A timeout is not evidence that a broadcast failed;
inspect that hash before retrying.
Provider failures use fixed categories for timeouts, authentication, rate limits,
reverts and transaction errors. Raw provider reasons, URLs and request details
are not printed; providers can reflect credentials in those strings.

The experimental Native execution-detail profile accepts an explicit reference
for an existing proposal admitted before execution:

```sh
pnpm safu native-execution-reference --proposal proposal.json \
  --transaction-hash <mined-outer-transaction-hash> \
  --native-url http://127.0.0.1:8787/ --native-token-env SAFU_NATIVE_TOKEN
```

This makes one authenticated request to an explicitly enabled owned loopback
service; it does not sign or broadcast. The initial profile is limited to owned
Geth 1.17.10 on chain 1337. The token comes from the named environment variable,
not a command argument. Attachment and each detail read independently verify
canonical inclusion, transaction-entry runtime and the Safe outcome; they do
not establish finality or current quorum. Unknown or pending execution remains
unsupported. After an uncertain response, inspect the retained reference before
an explicit retry. See [the owned profile and limits](docs/native-owned-chain-qualification.md#experimental-executed-detail-profile).
Native/API routes remain disabled in production.

The CLI supports import, review and EOA approval for **Safe 1.3.0, 1.4.0, 1.4.1,
and 1.5.0**, including their L2 variants. Simulation and execution require exact
recognized official EVM runtimes and currently cover **1.3.0, 1.4.1 and 1.5.0**.
Safe 1.4.0 and unknown runtimes fail closed before estimation or broadcast while
review and signature export remain available. EOA approvals support **EIP-712 and
Safe personal-sign**. Imported signatures
retain their original bytes: typed approvals use `v=27/28`, personal-sign approvals
use Safe's `v=31/32` encoding over the raw Safe hash. Safu's signing action remains
EIP-712 only. Receipt verification uses the selected
release's event layout: 1.3.0 stores the transaction hash in event data; later
releases index it. A successful outer receipt alone is insufficient.
Contract-owner signatures, passkeys and owner enrollment remain planned.
Local-only full-proposal publication and separately relayed EOA signatures have
[exact-receipt import and offline recovery](docs/approval-publication.md).
The read-only `publication-scan` command discovers references in one explicit,
bounded block range; see [history discovery](docs/publication-history.md).

An independently installed [read-only recovery page](docs/independent-recovery.md)
reviews retained files offline and optionally checks a user-entered independent
RPC. Its separate static build needs neither the Safu domain nor Safe Transaction
Service. It cannot sign, execute or discover missing files; a checked snapshot is
not execution authority.
No publisher is publicly deployed.
Checking `VERSION()` and hash agreement does not attest
an arbitrary deployment's bytecode. Read [the implementation state](docs/STATE.md)
and [contract provenance](docs/contracts.md) before extending the supported scope.

## Browser app and service

The app saves named bookmarks for existing Safes from the four supported versions.
Each account has an [Overview, Assets, Transactions, Contacts and Settings workspace](docs/account-workspace.md),
with shareable account/transaction URLs, Queue/History tabs, a New transaction chooser and a network-aware Receive QR. Native Back/Forward protects undownloaded approvals; missing transaction evidence stays explicit.
Connect an owner wallet to discover and select accounts, or import by address.
The optional owner index is used only during import; selected membership is
verified through fresh RPC reads. Discovery rows link to the matching account in Safe
so you can check its context before choosing a name. Names and saved accounts remain browser-local. On mobile, the account name opens
a saved-Safe picker with local name/network/address search; switching reads only the selected
account. Choosing another saved Safe asks before clearing approvals not marked
downloaded. Back/Edit and the Your Safes, Import and Manage sidebar actions ask
before clearing those approvals too. Ordinary links and browser unload remain
outside this confirmation; download before leaving or reloading.
Selecting the current account preserves its open review without additional reads.
Manage Safes and Contacts offer [browser-data export and import](docs/browser-data.md)
for named bookmarks and Contacts. Import previews additions and name conflicts
before an explicit Apply; proposals, approvals and wallet sessions are excluded.
Its account overview reads the native balance, owners, and threshold. A guided
Settings flow prepares [owner and threshold changes](docs/safe-governance.md)
as normal reviewed Safe transactions, with explicit requested policy and drift
checks before signing and execution. It does not update permissions directly.
Settings also displays [execution extension observations](docs/safe-extensions.md)
in compact guard, fallback handler and module columns. These bounded reads stay
separate from authorization and never enable signing or execution.
Send → Review → Approval prepares a single call. Preparation and inspection
errors stay beside Review, retain inputs, and clear on editing or retry. Advanced import preserves
a complete proposal, checks its hash and account state against a pinned block, and requests
an EIP-712 signature from a connected EOA owner wallet. It exports the same proposal
and signature JSON used by the CLI. **Download transaction** combines the proposal
and checked approvals into one file for another owner's **Open transaction** flow.
The same file can merge into an already open review. If received approvals no
longer match the current Safe, explicit proposal-only recovery runs a fresh check
without importing them. Proposal-only and approvals-only files remain available.
See [owner exchange](docs/browser-handoff.md).
Owners can approve imported current or future
nonces; consumed nonces are refused. Queued approvals use current ownership and
do not apply earlier transactions, which can change owners or threshold. Simulation
and execution still require the current nonce. Import other owners’ approval files to verify,
deduplicate, remove and download a combined collection. Counts reflect the displayed
account snapshot, not a promise of execution; refresh before continuing. Collection
is local to the open review and is lost on leaving or reloading, so download first.
Files are limited to 16 and 1 MiB total per import, with at most 256 entries.
Saved bookmarks contain only network, address,
and name in browser storage. Optional transaction snapshots use a separate store
and can include public approval candidates; neither store establishes authority. A separate, explicit execution action submits a complete owner quorum through the connected wallet. Once the observed quorum is collected, review foregrounds fee-payer connection, simulation and execution; extra owner approval remains optional. Signed fields and the full hash stay visible before those actions.
Importing or opening a saved Safe fills missing recent pending-proposal and
multisig-history snapshots automatically. A finite private Worker job fetches and
parses public source records; the browser resumes its handle after reload and
loads further successful pages as they become visible. Retained snapshots remain
usable when the source is unavailable. Clear suppresses automatic importing until
explicitly resumed. Review rechecks the complete proposal, candidate signatures
and fresh account state. Files and onchain reconstruction remain independent;
there is no authoritative hosted pending queue. See [transaction import](docs/safe-activity.md)
and [background jobs](docs/background-imports.md) for coverage and bounds.
History also observes a bounded recent page of incoming native/ERC-20 transfers
automatically. A compact Received section keeps source metadata and coverage
separate from multisig proposals; see [incoming transfers](docs/incoming-transfers.md).

Each imported transaction offers calldata details with every raw signed field.
Details prefers a known job's versioned explanation and falls back to the shared
offline decoder. Explanations and indexed history establish neither historical
effects nor current approval authority.

**Interact with contract** looks up a source-associated ABI for an explicit target,
then prepares a zero-native-value call from named, typed inputs. It enters the same
complete Review and owner-approval flow. Flat scalar inputs are supported; arrays,
tuples, conflicting definitions and known selector collisions remain unavailable
in this form. See [contract interactions](docs/contract-interactions.md) for limits
and what the ABI evidence establishes.

**Batch transaction** prepares two to eight ordered native payments, ERC-20
transfers and contract calls with one Safe nonce. Import bounded Safe Transaction
Builder v1.0 files or edit, reorder and duplicate actions locally. **Import Safe
JSON** also accepts file/drop/paste input with bounded arrays and tuples. One
imported call opens directly in ordinary Review; two to eight remain a batch. One focused
editor reuses observed token units or the existing scalar ABI composer; Review
freezes the exact bytes and shows compact expandable actions. It verifies the
fixed official helper's runtime before approval and execution preparation.
Missing code leaves single payments available. See [batches](docs/native-batches.md)
for import limits, recipient behavior, costs and remaining gates.

**Open transaction** also accepts retained combined publication evidence. It
recovers the proposal and EOA approvals locally, then checks the current Safe.
History stays unverified; current ownership and nonce remain separate. See
[browser recovery](docs/browser-recovery-evidence.md) for limits and local proof.

**Assets** automatically requests a small first page of Alchemy suggestions for
the selected Safe, then checks current balances and units independently. Native,
tracked and discovered assets share one compact holdings table, with exact values
and management in Details. Send can choose from current observed assets without
another data paste. Labels
are unverified. Tracking stores an address preference; suggestions never supply
Send metadata or signing state. Manual tracking and additional pages remain available. See [token suggestions](docs/token-discovery.md)
for coverage, paging and resource limits.

Review explains standard-shaped token transfers and approvals, preserves ambiguous
interpretations, and expands possible MultiSend batches within fixed bounds. Raw
signed fields remain visible. Online Overview, Queue and Review automatically try
bounded source-associated evidence for unresolved root calls. Root CALL review can
also explicitly look up the ABI at
an implementation observed through exact canonical ERC-1167 runtime or the fixed
ERC-1967 slot. Separate evidence preserves the signed target and distinguishes the
observed mechanism from unverified behavior; it cannot seed guided composition.
These explanations do not attest contract behavior
or execution effects. `pnpm safu decode --proposal <file>` provides the same reader
offline without RPC or a private key. See [transaction explanations](docs/transaction-decoding.md).

```sh
pnpm build
pnpm dev:service   # Worker and built app on localhost:8787
# For browser hot reload in a second terminal:
pnpm dev:app       # Vite proxies /api to localhost:8787
```

The service supports the configured major Alchemy EVM networks through the
dedicated Safu Alchemy project, including Ethereum, Base, Arbitrum, Optimism,
Polygon, HyperEVM, Robinhood, BNB Chain, and Avalanche. Store its API key as
an `ALCHEMY_API_KEY` Cloudflare Worker secret, never a browser environment variable.
No RPC key, production secret, or live endpoint response is needed to build or run
CI. See [service configuration](apps/service/README.md). Cloudflare and Depot use
personal accounts; the explicitly approved Alchemy project is the RPC exception.

```sh
pnpm exec playwright install chromium
pnpm app:smoke
SAFU_ACCOUNT_ROUTES_REPORT=/tmp/safu-account-routes.json pnpm app:account-routes
SAFU_ACCOUNT_ROUTES_BROWSER=webkit SAFU_ACCOUNT_ROUTES_REPORT=/tmp/safu-account-routes-webkit.json pnpm app:account-routes
SAFU_ACCOUNT_SCREENSHOTS=/tmp/safu-account-workspace pnpm app:account-workspace
SAFU_CONTACTS_REPORT=/tmp/safu-contacts pnpm app:contacts
SAFU_BROWSER_DATA_REPORT=/tmp/safu-browser-data pnpm exec tsx apps/app/test/browser-data.browser.ts
SAFU_ACCOUNT_RACE_REPORT=/tmp/safu-account-section-race.json pnpm app:account-section-race
pnpm app:native-batch-worker
SAFU_ACTIVITY_SCREENSHOTS=/tmp/safu-activity-screens pnpm app:safe-activity
SAFU_ACTIVITY_DETAILS_SCREENSHOTS=/tmp/safu-activity-details-screens pnpm app:safe-activity-details
SAFU_DESKTOP_SWITCH_SCREENSHOTS=/tmp/safu-desktop-switch-screens pnpm app:desktop-safe-switch
SAFU_DESKTOP_SWITCH_BROWSER=webkit SAFU_DESKTOP_SWITCH_SCREENSHOTS=/tmp/safu-desktop-switch-webkit pnpm app:desktop-safe-switch
SAFU_DIALOG_FOCUS_SCREENSHOTS=/tmp/safu-dialog-focus pnpm app:dialog-focus
SAFU_REVIEW_EXIT_SCREENSHOTS=/tmp/safu-review-exit pnpm app:review-exit
SAFU_PICKER_SEARCH_SCREENSHOTS=/tmp/safu-picker-search pnpm app:picker-search
SAFU_BATCH_FEEDBACK_SCREENSHOTS=/tmp/safu-batch-feedback pnpm app:native-batch-feedback
SAFU_SEND_FEEDBACK_SCREENSHOTS=/tmp/safu-send-feedback pnpm app:send-feedback
SAFU_SEND_AGAIN_REPORT=/tmp/safu-send-again pnpm exec tsx apps/app/test/send-again.browser.ts
SAFU_SEND_MAX_SCREENSHOTS=/tmp/safu-send-max pnpm app:send-max
SAFU_IMPORT_ALIAS_SCREENSHOTS=/tmp/safu-import-alias pnpm app:import-alias
SAFU_IMPORT_ALIAS_MANAGE=candidate SAFU_IMPORT_ALIAS_SCREENSHOTS=/tmp/safu-manage-presentation pnpm app:import-alias
SAFU_CONTRACT_FEEDBACK_SCREENSHOTS=/tmp/safu-contract-feedback pnpm app:contract-feedback
SAFU_IMPLEMENTATION_ABI_SCREENSHOTS=/tmp/safu-implementation-abi pnpm app:implementation-abi
SAFU_CLONE_AUTO_REPORT=/tmp/safu-clone-abi-automatic pnpm app:clone-abi-automatic
SAFU_SAFE_IMPORT_REPORT=/tmp/safu-import-proof.json pnpm app:safe-import-worker
```

The browser smoke fixture owns a local Anvil chain and Worker, deploys the pinned
Safe, exercises proposal review and signing with a synthetic injected wallet, and
checks refusal paths. It sends no public-chain transaction. Physical wallet and
device acceptance, public-chain execution, audits, and onchain coordination
remain separate gates. Browser execution attests recognized official Safe runtimes;
see [execution checks and limits](docs/browser-execution.md).

## Repository

| Path            | Purpose                                                                          |
| --------------- | -------------------------------------------------------------------------------- |
| `packages/core` | Versioned proposal schema, Safe hashing, EOA validation, signature packing       |
| `apps/app`      | React browser app for Safe state, proposal review, and wallet approval           |
| `apps/service`  | Hono Worker with bounded read-only Alchemy RPC and same-origin app assets        |
| `apps/cli`      | Offline decode plus local propose, inspect, sign, simulate, and execute commands |
| `contracts`     | Locked public upstream sources and execution/refusal fixtures                    |
| `apps/site`     | Astro product website: overview, architecture, security, roadmap                 |
| `scripts`       | Local end-to-end demo and zero-debt quality checks                               |
| `docs`          | Architecture, provenance, quality policy, and current state                      |

`safu.biz` serves all product pages. The application is configured for `app.safu.biz`. There is no separate docs site. Start the site locally with
`pnpm dev`. [Site development and deployment](apps/site/README.md) uses the personal
Cloudflare account and the pinned `cf` CLI. No Hyperlane account or private
dependency is required. Source builds do not fetch live application data. The bounded transaction reader is described in [transaction decoding](docs/transaction-decoding.md).

Turbo uses local caching explicitly. Contract dependencies come from committed
Soldeer pins; normal installation refuses changes to accepted manifests/locks.
New dependencies observe the configured package release-age threshold.

TypeScript **7.0.2**, Oxlint **1.89.0**, and Oxfmt **0.74.0** are pinned to the
current stable releases checked at bootstrap. The Astro checker alone uses
TypeScript **6.0.3** until its compiler-API integration supports TS7. Formatting,
including Astro templates, runs through Oxfmt.

## Contribute

Run `pnpm check`, `pnpm test`, `pnpm demo`, `pnpm safe:versions`, `pnpm publication:demo`, and
`pnpm approval:demo`, `pnpm history:demo`, and `pnpm app:smoke` before a behavior-changing PR.
Quality policy and diagnostic fingerprints are checked against the merge base;
ordinary CI cannot refresh a baseline to hide findings. See
[quality checks](docs/quality.md), [CI](docs/ci.md), [contribution guidance](CONTRIBUTING.md),
and [security reporting](SECURITY.md). Third-party contracts retain their original
licenses; see [notices](THIRD_PARTY_NOTICES.md).
