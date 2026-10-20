# API generation: initial assessment

Assessed on 2026-10-20 against Safu source `d2bca42031d1e3d1c76d7566f80b05de05ec4463`.
This is source research and a proposed experiment. No generator was installed,
generation benchmark run, API changed or adoption established.

## Existing consumers and authority

The useful target is a versioned HTTP contract shared by SDKs, API-facing CLI
commands and documentation. Today the [App client](../apps/app/src/api.ts) repeats
methods, paths and query encoding from the [Hono service](../apps/service/src/index.ts),
while importing runtime schemas from [core](../packages/core/src/index.ts).
Version the HTTP contract separately from canonical proposal/evidence schema versions.

| Existing surface                                                         | Actual behavior and boundary                                                                                                                     |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `POST /api/proposal/inspect`                                             | Parses a canonical proposal, checks configured-chain RPC state and returns serialized inspection; App additionally checks native-batch evidence. |
| `POST /api/proposal/simulate-draft`, `POST /api/proposal/simulate`       | Bounded simulation with cancellation; neither broadcasts.                                                                                        |
| `GET /api/retained-imports/transactions/:hash?chainId=…&safe=…&offset=…` | Paginated retained observations, validated against selected scope/hash; reading does not renew expiry or establish current authority.            |
| `POST /api/import-jobs`, `DELETE /api/import-jobs/:id`                   | Start/cancel bounded import work; job capability and lifecycle handling live outside simple request declarations.                                |
| `safu propose`, `safu decode`                                            | Local construction/decoding through core, independent of HTTP.                                                                                   |
| `safu publication-recover`, `safu approval-publication-recover`          | Offline validation/recovery of exported evidence; distinct from the service's reference-based recovery API.                                      |
| `safu sign`, `safu simulate`, `safu execute`                             | Caller-local key/RPC workflows; execution broadcasts only after fresh checks. They are not wrappers around service endpoints.                    |

See the [retained routes](../apps/service/src/retained-import-routes.ts),
[import-job client](../apps/app/src/import-job-client.ts),
[CLI dispatch/help](../apps/cli/src/index.ts) and [CLI runtime](../apps/cli/src/runtime.ts).
The service already has [reference-based publication recovery](../apps/service/src/publication-routes.ts) (`POST /api/publications/recover`) and import-job POSTs.
A general canonical-proposal/approval submission API and execution-broadcast endpoint remain future backend work.

The separate [Safe Transaction Service compatibility assessment](safe-transaction-service-compatibility.md)
maps a possible base-URL migration contract for API Kit and REST consumers. It
records backend and completeness gaps plus a proposed consumer contract fixture;
no compatibility API or generator adoption is established.

These are existing command shapes for a future owned local fixture, not commands
executed during this assessment. `proposal.json` must contain its synthetic Safe's
canonical proposal, and the local service must use loopback-only fixture RPC via
`SAFU_RPC_URLS_JSON`; no hosted RPC credentials are needed:

```sh
curl --fail-with-body http://127.0.0.1:8787/api/proposal/inspect \
  -H 'Content-Type: application/json' --data-binary @proposal.json
pnpm safu decode --proposal proposal.json
```

The worklist's submit → validate/persist → discover agent workflow needs separate
backend design: request identity, idempotency/conflict rules, bounded admission,
retention, indexing and status/audit responses. A generator cannot supply those
semantics. Supported signature bytes may come from an EOA, wallet, Turnkey, HSM or
other caller-managed signer without introducing a required custody SDK. The
coordinator must validate through core, receive no private keys, and gain no Safe
owner/module authority. Storing an approval must never execute it. Fresh chain,
Safe, transaction, nonce, quorum and runtime checks remain execution requirements;
indexed readiness and successful simulation do not authorize submission.

## Forge at a reproducible source pin

[Cloudflare's introduction](https://blog.cloudflare.com/forge-open-source-generation-pipeline/)
describes OpenAPI-driven generation and a common command model that can include
handwritten local commands. That model fits Safu's mixed HTTP/local CLI. The
[repository README][forge-readme] calls the project early and focused on the cf
CLI; its broader language/documentation roadmap is not proof of Safu compatibility.

This assessment pins Forge to commit
[`260488a28036586904e9a020dea46a9bcdcea553`](https://github.com/cloudflare/forge/commit/260488a28036586904e9a020dea46a9bcdcea553).
The [Rust package][forge-cargo] and [npm package manifest][forge-package] both
declare `0.1.0`; this does not establish the identity/availability of a registry
tarball. [Apache-2.0][forge-license] requires preserving applicable license and
attribution notices when distributing upstream code, including copied runtime.

The [current CLI source][forge-cli] accepts an OpenAPI JSON document and `ts` or
`wasm://PATH` targets. [Package documentation][forge-package-readme] describes a
Node launcher with platform-native binaries (macOS/Linux/Windows, arm64/x64).
The [package manifest][forge-package] requires Node ≥18; TypeScript plugin authors need `jco` (`1.37.0` in this source).
Source-workspace development instead declares Node ≥26, pnpm `12.11.2`, Rust
`1.99.0` and `wasm32-unknown-unknown` in its [manifest][forge-workspace] and
[toolchain][forge-toolchain]. Building packaged plugin-capable binaries uses
`--features wasm`; the plugin interface is `forge:plugin@0.3.0` at this pin.
Safu already pins Node `26.10.0` and pnpm `12.11.2`; this alone proves no runtime fit.

There are concrete stock TypeScript runtime mismatches:

- [Transport construction][forge-transport] requires a nonempty bearer token and emits an
  Authorization header. Safu's selected public reads/inspection need no such token.
- It forwards `AbortSignal`, but reads the full response with `response.text()`;
  Safu's client caps JSON at 1 MiB and validates success/error envelopes.
- The [codec contract][forge-codec] converts wire values and preserves shape mismatches; it
  does not replace core validation. Generated pagination also needs Safu's explicit
  page/work ceilings rather than unbounded iteration.

Therefore, using the stock generated client unchanged would lose required
properties. Adding a dummy token or removing shared runtime checks is not an
acceptable integration. Plugin generation is a candidate, not an adopted remedy.

## Approach and smallest useful experiment

| Approach                                                             | Benefit                                                                             | Cost or unresolved condition                                                                                                          |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Current handwritten client/CLI                                       | Existing runtime behavior and refusal coverage                                      | Duplicated HTTP paths, encoders and help can drift.                                                                                   |
| Shared route metadata + Zod wire-schema export + small local emitter | Reuses core and existing bounded transport; establishes a small comparison baseline | Must supply operation/status/header metadata and separately preserve semantic refinements; a local generator still needs maintenance. |
| Same versioned OpenAPI + pinned Forge plugin                         | Common input can support SDK, CLI and docs outputs                                  | Plugin/build/provenance cost; stock runtime mismatches above; cross-language and CLI parity remain unproven.                          |

Safu uses Zod `4.6.7`. [Zod's JSON Schema conversion](https://zod.dev/json-schema)
can describe wire structure, but transforms are not generally representable and
input/output modes differ. Core checksum normalization, canonical EIP-712 hash
verification and cross-field evidence checks must remain runtime operations.
Fail export on unsupported constructs; do not silently emit `{}` or use generated
types as proof of validity. Keep explicit reviewed wire mappings where needed.

Propose one disposable two-operation experiment: inspection POST plus retained
transaction GET, using their existing core schemas and synthetic responses. Emit
versioned OpenAPI, operation declarations, API-facing CLI/help metadata and docs
into temporary output. Compare a small metadata emitter with a Forge plugin that
calls Safu's existing validated/bounded transport. Include offline `decode` as
handwritten command metadata; keep its implementation and direct-RPC CLI intact.
Do not invent a submission endpoint or migrate production callers in this probe.

Proposed acceptance criteria, all requiring new measurements:

1. Two clean generations from identical pinned inputs produce identical hashes;
   an operation/schema change changes output, and stale output fails a drift check.
2. Exact methods, paths, query encoding, statuses and error codes match both
   selected handlers. Exercise strict/unknown fields, decimal strings, hex/hash
   mismatch, malformed/oversized JSON, scope mismatch, expiry and pagination ends.
   Shared core rejects the same invalid inputs/responses before and after generation.
3. Abort before request and between pages starts no subsequent fetch/RPC work;
   one-page reads stay one-page, no automatic retry or new authorization header
   appears, and existing byte/rate/concurrency/deadline ceilings remain unchanged.
   Inspection retains its 1 MiB body/10-second request, eight concurrent reads per isolate and 30 reads/minute per IP within each isolate.
4. On the same machine/source, record three paired clean-generation and cold CLI
   startup runs (elapsed time/peak RSS), generated bytes, shipped gzip JS and
   existing CI step cost. Require no extra generator dependency in App runtime and
   no shipped JS increase for these equivalent operations before proposing cutover.
5. Existing local/refusal tests still pass; offline decode needs neither network
   nor key. Demonstrate deletion of both selected duplicate operation declarations
   in a disposable caller cutover, without bypassing evidence checks or maintaining
   a parallel compatibility client. Generated outputs stay out of Git.

Decision: proceed only to this reversible comparison when scheduled. Forge
adoption, net maintenance/performance benefit and API-first coordination remain
unproven. A later backend slice must separately prove canonical proposal plus
external approval submission → discover/readback, replay/conflict behavior and
fresh execution authorization before that worklist milestone can close.

[forge-readme]: https://github.com/cloudflare/forge/blob/260488a28036586904e9a020dea46a9bcdcea553/README.md
[forge-cargo]: https://github.com/cloudflare/forge/blob/260488a28036586904e9a020dea46a9bcdcea553/Cargo.toml
[forge-package]: https://github.com/cloudflare/forge/blob/260488a28036586904e9a020dea46a9bcdcea553/packages/forge/package.json
[forge-license]: https://github.com/cloudflare/forge/blob/260488a28036586904e9a020dea46a9bcdcea553/LICENSE
[forge-cli]: https://github.com/cloudflare/forge/blob/260488a28036586904e9a020dea46a9bcdcea553/src/bin/forge/main.rs
[forge-package-readme]: https://github.com/cloudflare/forge/blob/260488a28036586904e9a020dea46a9bcdcea553/packages/forge/README.md
[forge-workspace]: https://github.com/cloudflare/forge/blob/260488a28036586904e9a020dea46a9bcdcea553/package.json
[forge-toolchain]: https://github.com/cloudflare/forge/blob/260488a28036586904e9a020dea46a9bcdcea553/rust-toolchain.toml
[forge-transport]: https://github.com/cloudflare/forge/blob/260488a28036586904e9a020dea46a9bcdcea553/src/bin/forge/ts/lib/src/transport.ts#L201-L302
[forge-codec]: https://github.com/cloudflare/forge/blob/260488a28036586904e9a020dea46a9bcdcea553/src/bin/forge/ts/lib/src/codec.ts#L1-L15
