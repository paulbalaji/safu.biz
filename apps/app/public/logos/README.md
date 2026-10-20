# Curated chain and asset artwork

These static SVGs are presentation hints. Adjacent chain names, native-currency symbols, token
contracts, and Safe addresses remain the authoritative visible identity. Artwork never selects a
chain or token and never participates in transaction validation, signing, or execution.

`chains/`, `tokens/dai.svg`, and `tokens/eth.svg` contain unchanged transparent `branded` artwork from Web3Icons at
commit `3cce0f390cf902f204a1b3d52f485bcc95d2fe9e`. DAI and WETH artwork is selected only by the
exact chain and contract identities recorded in `PROVENANCE.json`; the shared ETH artwork does
not turn native ETH or an arbitrary `WETH` symbol into a supported token identity.
`tokens/hyper-ethereum.svg` is unchanged artwork from the Hyperlane Registry at commit
`cd1b8032e8cb5b1725af802bed00ba500662f189` and is selected only for Ethereum contract
`0x93A2Db22B7c736B341C32Ff666307F4a9ED910F5`.

The Web3Icons `background` variants have full-square fills; the selected `branded` variants
retain the upstream mark geometry and colors without those backgrounds. Ethereum and ETH use
the upstream multicolor diamond. Brand shapes such as Arbitrum’s hexagon, Base’s square mark,
Scroll’s parchment and HYPER’s masked circle remain intact. The SVGs stay vector artwork; no
paths were deleted or recolored locally. Monochrome and bright marks still need appropriate
contrast against their presentation surface in both palettes.

See `PROVENANCE.json` for each source path, byte size, SHA-256 digest, and the pinned HYPER route
record. The copied MIT license texts are `web3icons-MIT.txt` and
`hyperlane-registry-MIT.txt`. Project and token names or marks may be trademarks of their
respective owners. Inclusion does not imply endorsement by those projects or by Safu.

The inventory test rejects symlinks, unexpected files, oversized assets, scripts, event handlers,
embedded active content, and external references. New chains and tokens remain usable without a
logo; expanding the catalog requires separately reviewed exact identity and provenance.
