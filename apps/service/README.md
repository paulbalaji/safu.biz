# Safu read API

This Worker serves the browser assets and a read-only Safe inspection API. It
does not hold owner keys, sign, submit transactions, persist proposals, or use
Safe's hosted transaction service.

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

| Route                                  | Result                                                                                  |
| -------------------------------------- | --------------------------------------------------------------------------------------- |
| `GET /api/health`                      | `{ "status": "ok" }`                                                                    |
| `GET /api/chains`                      | Configured chains with IDs, names, `nativeCurrencySymbol`, and `nativeCurrencyDecimals` |
| `GET /api/safe?chainId=1&address=…`    | Safe state at one fetched block                                                         |
| `GET /api/balance?chainId=1&address=…` | Native balance and its fetched block, in exact base units                               |
| `POST /api/proposal/inspect`           | Canonical proposal inspection at one fetched block                                      |

Balance reads pin `eth_getBalance` to a fetched block after checking the provider chain ID.
They are refreshed independently from account state and never establish signing readiness.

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
deadline. RPC requests use no retries, a five-second transport timeout, and a
ten-second total read deadline with cancellation. Admission is bounded to eight
concurrent reads and thirty attempts per minute per client IP within an isolate;
the rate map has at most 512 entries. These local bounds do not establish a
global provider quota. API responses are not cached. Errors return sanitized
`{ "error": { "code": "…", "message": "…" } }` without provider details.

The Worker adds a restrictive content security policy and other browser headers
to API and asset responses. Unknown API paths remain JSON errors; they never
fall through to the browser application.

## Verification

Run the package typecheck and tests after building the shared core. The root
build produces browser assets before the Worker bundle. Local tests, a Worker
build, remote CI, deployment, and live readback are separate verification gates.
