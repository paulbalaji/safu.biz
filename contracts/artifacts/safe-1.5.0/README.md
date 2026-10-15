# Official Safe 1.5.0 artifacts

These three files are unmodified Hardhat artifacts from the official
`@safe-global/safe-smart-account@1.5.0` npm tarball. The published SHA-512
integrity was checked before extraction. `provenance.json` pins the tarball,
source commit and SHA-256 of each exact file. Upstream source is already pinned
in `contracts/soldeer.lock`; its license and corresponding source remain available
as described in `THIRD_PARTY_NOTICES.md`. These bytes are LGPL-3.0-only, not
first-party MIT code. No package lifecycle script was executed.

Owned local-chain browser fixtures deploy this official creation bytecode so
runtime identity tests use the released metadata bytes. The eight existing
source-compiled release fixtures remain semantic execution oracles; their
metadata deliberately differs, and their hashes are not production allowlist
entries. Preserve all bytecode metadata; do not regenerate these files from
our build or add a test-only runtime bypass.
