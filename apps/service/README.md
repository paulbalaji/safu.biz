# Safu read API

This Worker serves the browser assets and a read-only Safe inspection API. It
does not hold owner keys, sign, submit transactions, or persist proposals.
Optional account discovery and transaction import use Safe's hosted index for
import suggestions and partial source snapshots. State, membership, proposal
inspection and signing checks use RPC.

## RPC configuration

Production RPC access uses a Safu-specific Alchemy key in the Cloudflare secret
binding `ALCHEMY_API_KEY`. The Worker constructs provider URLs internally. Keep
the key in Cloudflare secrets, never plaintext configuration, source, browser
assets, request parameters, logs, or exported proposal files. Configure the
secret using the personal Cloudflare CLI before deploying; do not paste its
value into shell arguments or commit it. Cloudflare and Depot remain personally
owned infrastructure.

Supported production mainnets are Ethereum, Base, Arbitrum, Optimism, Polygon,
BNB Smart Chain, Avalanche, Gnosis, HyperEVM, Robinhood Chain, Monad, Unichain,
Linea, Scroll, ZKsync Era, Mantle, Sonic, Berachain, Ink, World Chain, Soneium,
Plasma, Katana, and Blast. Test networks are Sepolia, Base Sepolia, Arbitrum
Sepolia, OP Sepolia, Polygon Amoy, Hyperliquid EVM Testnet, and Robinhood Chain
Testnet. Provider availability does not establish supported Safe deployment
bytecode on every network.

`/api/chains` returns only IDs, display names, and native currency symbols and
decimals. These units come from the pinned viem chain metadata; Polygon uses
POL, HyperEVM uses HYPE, and Robinhood Chain, Blast, and Scroll use ETH. Without
a configured key, production chains are absent. There is no public provider
fallback and callers cannot select an RPC URL.

For an isolated local Anvil fixture only, `SAFU_RPC_URLS_JSON` can map a chain ID
to `{ "name": "Local Anvil", "rpcUrl": "http://127.0.0.1:8545" }`. Only loopback
URLs are allowed in this development setting. Do not put production URLs or
credentials there. The JSON map and Alchemy key are server bindings; neither is
returned to the client. Local fixture currency metadata defaults to ETH with
18 decimals; `nativeCurrencySymbol` and `nativeCurrencyDecimals` can explicitly
override it for a development fixture. The combined configuration is capped at
32 chains.

## API

| Route                                                         | Result                                                                                  |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `GET /api/discovery/chains`                                   | Configured chain IDs with optional candidate-index coverage                             |
| `GET /api/discovery?chainId=1&owner=…&offset=0`               | Up to 20 candidate Safe addresses and local pagination offset                           |
| `GET /api/safe-import?chainId=1&safe=…&kind=pending&offset=0` | One bounded pending or history source page; no current authority                        |
| `POST /api/import/verify`                                     | Fresh owner membership for at most four selected accounts                               |
| `GET /api/health`                                             | `{ "status": "ok" }`                                                                    |
| `GET /api/function-signatures?selector=0xa9059cbb`            | Optional unverified public function signatures for exactly one selector                 |
| `GET /api/chains`                                             | Configured chains with IDs, names, `nativeCurrencySymbol`, and `nativeCurrencyDecimals` |
| `GET /api/safe?chainId=1&address=…`                           | Safe state at one fetched block                                                         |
| `GET /api/balance?chainId=1&address=…`                        | Native balance and its fetched block, in exact base units                               |
| `GET /api/token-discovery?chainId=1&safe=…&pageKey=…`         | Explicit bounded token suggestions with unverified symbol labels                        |
| `POST /api/proposal/simulate`                                 | Bounded exact-quorum simulation with recognized runtime identity                        |
| `GET /api/execution?chainId=1&safe=…&transactionHash=…`       | Read-only transaction and canonical receipt evidence                                    |
| `POST /api/proposal/inspect`                                  | Canonical proposal inspection at one fetched block                                      |

Balance reads pin `eth_getBalance` to a fetched block after checking the provider chain ID.
They are refreshed independently from account state and never establish signing readiness.

Token suggestions use the same server-only RPC configuration and a separate
discovery attempt budget. They return addresses and optional labels, never token
balance/decimal snapshots or authority. See [token suggestions](../../docs/token-discovery.md)
for supported networks, transport/paging limits and the local fixture's source mocks.

State responses contain `chainId`, `safe`, decimal-string `blockNumber` and
`nonce`, `version`, `owners`, and `threshold`. Proposal inspection additionally
returns `contractHash` and `nonceMatches`. Shared response schemas live in
`@safu/core`. A stale nonce is reported as `nonceMatches: false`; inspection
does not authorize signing or execution.

Safe 1.3.0, 1.4.0, 1.4.1, and 1.5.0 are supported, including base and L2 variants. All state reads and the contract hash use the same
block number, after checking the provider chain ID. Owner sets and thresholds
are bounded to 256. Version/hash checks do not attest arbitrary deployment
bytecode or the meaning of arbitrary transaction targets.

JSON input is limited to 1 MiB of actual streamed bytes, with a five-second body
deadline. RPC responses are bounded to 1 MiB of actual streamed bytes before JSON parsing.
Redirects are not followed. RPC requests use no retries, a five-second transport timeout, and a
ten-second total read deadline with cancellation. Admission is bounded to eight
concurrent reads and thirty attempts per minute per client IP within an isolate;
the rate map has at most 512 entries. These local bounds do not establish a
global provider quota. API responses are not cached. Errors return sanitized
`{ "error": { "code": "…", "message": "…" } }` without provider details.

The Worker adds a restrictive content security policy and other browser headers
to API and asset responses. Unknown API paths remain JSON errors; they never
fall through to the browser application.

## Optional contract ABI evidence

`GET /api/contract-abi?chainId=…&address=…` retains direct-target v1 evidence.
`mode=implementation` returns separate same-block implementation ABI evidence.
Exact canonical ERC-1167 runtime is recognized first (five RPCs); other code uses
an ERC-1967 slot observation (six RPCs, dispatch unverified). Both use one bounded
implementation source GET. Clone evidence preserves the complete runtime and
embedded address; it does not establish effects or authority. The old slot-specific
mode is removed. Direct lookup remains source-first, with zero RPCs for a source
miss and four on success. Unknown/repeated query
fields refuse before work. Both modes share one ABI action, source/IP budgets,
cooldown and the existing read admission/deadline. Neither calls, signs, writes,
follows redirects or recursively resolves contracts. See
[ABI evidence](../../docs/contract-abi.md) for context and refusal limits.

## Optional function signatures

The lookup route sends only an exact four-byte selector to the fixed
`https://www.4byte.directory/api/v1/signatures/` origin. It accepts no target,
calldata, chain, provider URL or pagination URL. Repeated/extra query parameters
are rejected. This route does not use RPC, credentials, owner authority or the
simulation endpoints. Core/client decoding independently recomputes selectors and
checks complete calldata encodings; the service response never asserts intent.

Actual response bytes are capped at 64 KiB before JSON parsing. Declared oversize
and streaming overflow both cancel upstream bodies. Redirects are not followed;
requests are not retried, and the total lookup deadline is three seconds with
cancellation. Two lookup slots are separate from the eight RPC/discovery slots.
Uncached starts are limited to two per second, with six attempts per minute per
client IP and at most 512 rate entries in each isolate. Invalid queries and cache
hits count as attempts. These are local resource limits, not global quotas.

The source packet includes provider, retrieval time and completeness. The cache
is limited to 64 entries and 512 KiB of serialized responses; nonempty results
expire after one hour and empty results after one minute. Retrieval time is not
refreshed on cache hits. Upstream429/5xx Retry-After applies an isolate-local
cooldown of one second to one hour. No upstream pagination is followed; additional
pages or inconsistent counts mark the packet incomplete. Sanitized errors leave
the browser's original transaction review available. No source/ABI lookup is
ever automatic on proposal import or required to sign/export/execute.

## Verification

Run the package typecheck and tests after building the shared core. The root
build produces browser assets before the Worker bundle. Local tests, a Worker
build, remote CI, deployment, and live readback are separate verification gates.

Discovery release checks must also fetch a real nonempty candidate page through
the deployed Worker and verify one public account through RPC. Node fetch mocks
do not establish Workers transport compatibility: Workers requires a global
receiver for native Fetch and supports manual/follow redirect modes. An explicit
`unavailable` response preserves manual import but does not pass the live discovery
acceptance gate. Do not log upstream credentials or private proposal data.

## Optional account discovery

Discovery is an import convenience, not a pending proposal store or authorization
source. A fixed reviewed map covers 25 of the 31 Alchemy networks. Soneium, Blast,
Arbitrum Sepolia, OP Sepolia, Polygon Amoy, and HyperEVM Testnet currently have no
configured Safe index coverage. `/api/discovery/chains` intersects that map with
the Worker's configured RPC chains. Manual import remains available everywhere
RPC is configured.

Candidate pages use Safe's paginated owner API with a fixed page size of 20.
The response contains `owner`, `chainId`, `status`, `safes`, and `nextOffset`.
Statuses are `ok`, `unsupported`, `unavailable`, and `rate_limited`; an unavailable
search never implies the owner has no accounts. Candidates can be stale or
unsolicited. Choosing one must trigger fresh RPC verification before saving it.
There is no candidate cache or automatic account import.

`POST /api/import/verify` accepts `{ owner, safes: [{ chainId, safe }] }`, with
one to four distinct references. It runs at most two account reads concurrently
and returns each reference with `verified`, `not_owner`, `unsupported`, or
`unavailable`. Only a verified result includes its fresh `state`. Every Safe read
uses the existing chain/version/quorum validation and one pinned block. A verified
membership result does not attest bytecode or establish future signing readiness.

The optional `SAFE_API_KEY` binding sends a Bearer token only to the fixed Safe API
origin. Keep production keys in server-side Cloudflare secrets. Without it,
discovery is best-effort exploration: Safe currently documents anonymous limits
of two requests per second and 5,000 per month. Production quotas and reliable
access require a suitable authenticated plan; see [Safe authentication](https://docs.safe.global/core-api/how-to-use-api-keys).
Authentication failures and exhausted quotas preserve manual import.

After provisioning a dedicated Safe API secret, build and deploy with
`SAFU_AUTHENTICATED_DISCOVERY=1` to require that binding. The default deployment
does not require a Safe account or token. Never set the token as a plaintext
configuration variable or a browser build variable.

Source requests refuse redirects and user-selected URLs, bound actual streamed
responses to 128 KiB, use a ten-second action deadline, and never retry. Pagination
is derived locally rather than following upstream URLs, with a maximum offset of
10,000. Discovery has a separate thirty-attempt-per-minute IP bucket from RPC,
plus two source starts per rolling second per isolate without queueing. These
bounds are local admission controls, not a global upstream quota. Discovery can
occupy at most two of the eight active read slots, preserving RPC capacity.
The browser retries a rate-limited network twice with bounded delays and offers
an explicit action to resume failed or unvisited networks. It does not retry
automatically forever. Selected import
verification uses the RPC bucket and the same ten-second deadline; cancellation
stops queued account reads. Responses and logs never include API keys or provider
connection strings.

## Optional transaction import

`GET /api/safe-import` accepts one `chainId`, `safe`, and `kind` (`pending` or
`history`), plus an optional `offset` (0, 2 or 4; defaults to 0). Unknown and repeated
parameters are refused. It uses the same reviewed 25-network index
map, existing optional server-only `SAFE_API_KEY`, source-start budget and discovery
admission slots. Unsupported chains return an explicit status without contacting
the source. The route makes one fixed-origin GET, never follows source URLs or
retries, and has a three-second total deadline. Declared and actual streamed JSON
bytes are capped at 1 MiB with strict UTF-8 and JSON content type. Each page has at
most two records, each bounded to 128 KiB calldata and 256 confirmation records.

The shared `@safu/core/safe-import` normalizer verifies all signed transaction fields
and canonical hash. It projects supported EOA approval candidates, omitting malformed
and unsupported entries with explicit counts. The Worker does not recover signers
or establish current owners, nonce or quorum. Explicit browser Review checks every
candidate before deduplication and then uses fresh ordinary proposal inspection.
`ok`, `unsupported`, `unavailable`, `rate_limited` and `auth_required` retain distinct
source outcomes without raw upstream errors. No server-side snapshot persistence
or source cache is introduced.

Anonymous access is exploration only under Safe's published limits. Optional
binding support does not establish a plan, quota or applicable use/retention
permission. Before sustained usage, establish those independently and verify
bounded authenticated access. Source failures preserve manual/file workflows.
See [transaction import](../../docs/safe-activity.md) for browser persistence,
recovery, coverage and local acceptance scope.

## Execution reads

Simulation accepts only a strict canonical proposal, packed EOA quorum
with typed (`v=27/28`) or Safe personal-sign (`v=31/32`) signatures,
and sender address. There is no caller-selected RPC, state override or transaction
submission endpoint. Contract-selected CCIP Read gateways are disabled. The browser policy requires zero signed refund gas price,
zero gas token and zero refund receiver; other imported proposals remain reviewable
and exportable without rewriting any signed field.

The service pins account reads, runtime identity, gas estimation and `eth_call`
to one block, rechecks its hash, and requires an exact `execTransaction` true
return at the chosen outer gas and explicit quoted gas price. The estimate RPC
receives the smaller of the block gas limit and 16,777,216 as its gas ceiling.
The initial gas limit is buffered once within that ceiling. Execution rechecks
the explicit reviewed `outerGasLimit` and `outerGasPrice` pair without obtaining
a different estimate or quote; a price below the pinned base fee is refused. There is no iterative
gas search or replacement transaction. Recognized browser runtime coverage and
remaining limits are documented in [browser execution](../../docs/browser-execution.md).

Simulation has a separate six-attempt-per-minute IP bucket and at most two
active slots within the existing eight, with no queue. These isolate-local
bounds are not a global provider quota. The read-only execution lookup uses
the ordinary read bucket, verifies chain and canonical block identity, and
returns at most 64 selected Safe outcome logs without truncating evidence.
Missing transactions or receipts remain pending; inconsistent or oversized
evidence is explicitly unverified. Neither endpoint establishes finality or
authorizes a wallet request.

The execution Worker requires Workers Paid and configures a 250 ms CPU limit.
Cloudflare rejects that setting on Free, preventing an accidental rollout that
relies on temporary CPU overage tolerance. A paid subscription and its usage
charges require owner approval; deploying configuration does not authorize a
billing change. See [execution resource limits](../../docs/browser-execution.md).
