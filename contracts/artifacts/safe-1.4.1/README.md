# Official Safe 1.4.1 account artifacts

`Safe.json`, `SafeL2.json`, and `SafeProxy.json` are unmodified Hardhat
artifacts from the official `@safe-global/safe-contracts@1.4.1` npm tarball.
The published SHA-512 integrity was checked before extraction.
`provenance.json` pins the tarball, source commit and SHA-256 of each exact file.
Upstream source is already pinned in `contracts/soldeer.lock`; its license and
corresponding source remain available as described in `THIRD_PARTY_NOTICES.md`.
These bytes are LGPL-3.0, not first-party MIT code. No package lifecycle script
was executed.

The isolated Safe release fixture installs the exact deployed runtime bytes on
an owned Anvil chain after creating and initializing its local accounts. This
tests released runtime recognition while retaining the eight source-compiled
release fixtures as separate semantic execution oracles. Installing code on an
owned chain is not a public deployment or network-presence claim.

`MultiSendCallOnly.json` is a separately pinned artifact with its own provenance
record in `docs/native-batch-runtime-provenance.json`.
