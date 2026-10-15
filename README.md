# Safu

Independent transaction coordination for Safe accounts. Agents propose, owners
approve, and the Safe enforces its current authorization rules.

This is the single monorepo for the transaction core, CLI, contracts, marketing
website, and documentation. It is a personal project, private during early
development and prepared for public release. First-party code is MIT licensed.

## Run the prototype

Install Git, Node from `.nvmrc`, and Foundry **1.5.0** (`forge` and `anvil` must be
on `PATH`). Use the exact pnpm version in `package.json`.

```sh
git clone git@github.com:paulbalaji/safu.biz.git
cd safu.biz
nvm use
npm install --global pnpm@12.11.2
pnpm install --frozen-lockfile
pnpm build
pnpm check
pnpm test
pnpm demo
```

The demo starts an isolated Anvil instance on a free loopback port, deploys the
pinned Safe singleton and proxy, and creates a 2-of-3 account. It uses the real
CLI to propose, sign, simulate, and execute a native transfer, an ERC-20 transfer,
and a MultiSend batch. It checks destination balances, consumed-nonce refusals,
and TypeScript hashes against the deployed Safe. It prints transaction receipts
and gas used, then stops its local chain and removes temporary files.

The demo uses public development accounts. It does not send transactions to a
public network. These keys must never hold real assets.

## CLI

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
arrays exported by the selected owners. Output files are created exclusively
with owner-only permissions and are never overwritten.

`execute` broadcasts after checking the chain, canonical hash, current nonce,
owners, threshold, all supplied signatures, and a successful simulation. It
prints an accepted transaction hash before waiting for inclusion. A timeout is
not evidence that a broadcast failed; inspect that hash before retrying.

The current CLI supports **Safe 1.5.0 and EIP-712 EOA signatures**. Contract-owner
signatures, passkeys, owner enrollment, the hosted coordinator, and the browser
application are planned. Checking `VERSION()` and hash agreement does not attest
an arbitrary deployment's bytecode. Read [the implementation state](docs/STATE.md)
and [contract provenance](docs/contracts.md) before extending the supported scope.

## Repository

| Path            | Purpose                                                                    |
| --------------- | -------------------------------------------------------------------------- |
| `packages/core` | Versioned proposal schema, Safe hashing, EOA validation, signature packing |
| `apps/cli`      | Local propose, inspect, sign, simulate, and execute commands               |
| `contracts`     | Locked public upstream sources and execution/refusal fixtures              |
| `apps/site`     | Astro marketing and docs, with separate static Worker outputs              |
| `scripts`       | Local end-to-end demo and zero-debt quality checks                         |
| `docs`          | Architecture, provenance, quality policy, and current state                |

`safu.biz` is the marketing hostname, `docs.safu.biz` serves documentation, and
`app.safu.biz` is reserved for the future application. Start the site locally with
`pnpm dev`. [Site development and deployment](apps/site/README.md) uses the personal
Cloudflare account and the pinned `cf` CLI. No Hyperlane account or private
dependency is required. Source builds do not fetch live application data.

Turbo uses local caching explicitly. Contract dependencies come from committed
Soldeer pins; normal installation refuses changes to accepted manifests/locks.
New dependencies observe the configured package release-age threshold.

TypeScript **7.0.2**, Oxlint **1.88.0**, and Oxfmt **0.73.0** are pinned to the
current stable releases checked at bootstrap. The Astro checker alone uses
TypeScript **6.0.3** until its compiler-API integration supports TS7. Formatting,
including Astro templates, runs through Oxfmt.

## Contribute

Run `pnpm check`, `pnpm test`, and `pnpm demo` before a behavior-changing PR.
Quality policy and diagnostic fingerprints are checked against the merge base;
ordinary CI cannot refresh a baseline to hide findings. See
[quality checks](docs/quality.md), [CI](docs/ci.md), [contribution guidance](CONTRIBUTING.md),
and [security reporting](SECURITY.md). Third-party contracts retain their original
licenses; see [notices](THIRD_PARTY_NOTICES.md).
