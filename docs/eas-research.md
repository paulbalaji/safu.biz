# EAS research for Safu

Date: 2026-10-18. This is a source-only assessment. It made no repository changes, accounts, signatures, transactions, provider calls, or deployments.

## Pinned inputs

- Safu: `8dcf4d9be8f2061d380d81507214d0a23c41fd56`, tree `e97863fe3d076e757776a6f529766b10d3242510`.
- EAS contracts: [`e6e970286ff18bbdfc5d8eff2742c5ece46040e4`](https://github.com/ethereum-attestation-service/eas-contracts/tree/e6e970286ff18bbdfc5d8eff2742c5ece46040e4). Its `package.json` says `1.9.0`, but the official deployment table is chain-specific; it lists Ethereum EAS `0xA120…e587`/Schema Registry `0xA7b3…BDF` as v0.26 and the OP/Base predeploys as v1.0.1. The repository package version is therefore not evidence that a given chain runs 1.9.0. The latest release tag visible during this review was v1.4.0.
- EAS SDK: [`9ebc43fc0345679c8a521a1f497592015b9deb17`](https://github.com/ethereum-attestation-service/eas-sdk/tree/9ebc43fc0345679c8a521a1f497592015b9deb17), tag/npm `2.10.0`.
- EAS docs: [`d4d3116003bcd77554c5a147e88a27fc03b19242`](https://github.com/ethereum-attestation-service/eas-docs-site/tree/d4d3116003bcd77554c5a147e88a27fc03b19242).

## What EAS proves, and what it does not

An onchain EAS record binds a schema UID, attester, recipient, creation time, optional expiry, revocation time, reference UID and arbitrary data. The contract rejects nonexistent schemas, already-expired creation requests, and revocable attestations under irrevocable schemas. Only the original attester can revoke an onchain attestation. See [`Common.sol`](https://github.com/ethereum-attestation-service/eas-contracts/blob/e6e970286ff18bbdfc5d8eff2742c5ece46040e4/contracts/Common.sol) and [`EAS.sol`](https://github.com/ethereum-attestation-service/eas-contracts/blob/e6e970286ff18bbdfc5d8eff2742c5ece46040e4/contracts/EAS.sol).

A verifier must not treat `isAttestationValid(uid)` as a complete validity oracle: the implementation only tests that the UID exists. Safu would still need to check the exact chain and EAS deployment, schema, attester trust, recipient, decoded data, expiry, revocation time, and any referenced statement.

Offchain attestations use an EIP-712 domain containing the EAS name/version, chain ID and verifying-contract address, and the SDK computes a content UID and verifies the attester signature. They cost no gas, but availability/indexing is external and their supplied time is not inherently trustworthy. Onchain `timestamp(uid)` proves that the bytes existed no later than the block timestamp; anyone can submit it, so the submitter is not the statement’s author. Offchain revocation is separate onchain state keyed by revoker and data. Primary references: [onchain versus offchain](https://github.com/ethereum-attestation-service/eas-docs-site/blob/d4d3116003bcd77554c5a147e88a27fc03b19242/docs/core--concepts/onchain-vs-offchain.md), [timestamping](https://github.com/ethereum-attestation-service/eas-docs-site/blob/d4d3116003bcd77554c5a147e88a27fc03b19242/docs/tutorials/timestamping-attestations.md), and [revocation](https://github.com/ethereum-attestation-service/eas-docs-site/blob/d4d3116003bcd77554c5a147e88a27fc03b19242/docs/core--concepts/revocation.md).

Onchain data is public and costs chain-dependent gas; the cost varies with payload, resolver and network, so no fixed gas number is defensible without a concrete schema/deployment estimate. Offchain signing is gas-free, but publication to IPFS, an indexer, timestamping, or revocation changes its availability, privacy and cost. Hashes can still disclose low-entropy or linkable facts. An EAS indexer/GraphQL result is retrieval evidence, not authority; validation must be possible from the signed/onchain record against pinned deployment data. See the official [privacy guidance](https://github.com/ethereum-attestation-service/eas-docs-site/blob/d4d3116003bcd77554c5a147e88a27fc03b19242/docs/core--concepts/privacy.md) and [schemas documentation](https://github.com/ethereum-attestation-service/eas-docs-site/blob/d4d3116003bcd77554c5a147e88a27fc03b19242/docs/core--concepts/schemas.md).

## Fit with Safu

Safu already has the stronger primitives needed for its main tasks:

- `packages/core/src/publication-coordination.ts:35-68` requires separately configured, distinct proposal and approval publishers. Lines 144-185 bind runtime code and deployment anchors, while lines 203-257 reconstruct canonical publication calldata and check `getTransactionHash` against `safeTxHash` before estimating a bounded zero-value publication.
- `docs/safe-ui-parity.md:100-116,237-241` requires reported events, checked owner signatures, receipts, simulation and current execution authority to remain distinct. Owner approvals are signatures over the exact Safe transaction domain and are counted only after fresh owner/quorum checks.

An EAS signature is a statement in the EAS domain. It is not a Safe owner approval, cannot satisfy Safe quorum, cannot authorize submission, and cannot prove execution. Converting it into any of those would create a second authority system and violate Safu’s existing boundary.

Ranked possible uses:

1. **Optional reviewer statement — potentially useful only with a real independent-review consumer.** A known reviewer could attest to the exact chain, Safe, `safeTxHash`, calldata hash and review-policy hash. Safu may display it as source evidence with the attester and lifecycle state. It must never change readiness, approval counts, simulation status or execution controls.
2. **Extension/module/guard audit claim — defer.** This could state that a named auditor reviewed exact runtime bytecode under a dated policy. It needs an explicit attester trust list, expiry/revocation policy, exact code hash and clear “claim, not runtime verification” presentation. Safu’s direct code/block-bound inspection remains authoritative.
3. **Build or source provenance — usually inferior to existing hashes plus Sigstore/SLSA-style provenance.** EAS helps only if cross-application onchain discovery is a concrete requirement; otherwise it adds a schema, deployment and indexing dependency without strengthening the content hash.
4. **Contacts, labels or reputation — reject.** Permissionless attestations introduce spam, impersonation, correlation and privacy concerns, and do not improve local user-owned labels.
5. **Owner approvals, quorum, proposal publication, or execution outcomes — reject.** Canonical Safe signatures, Safu’s publisher evidence and chain receipts are more direct and authoritative.

## Small local-only experiment

Do not add the SDK or register a schema yet. Build one isolated local vector using Safu’s existing `viem` dependency and the official SDK source as an independent oracle:

- Strict `safu.review-statement.v0` payload: `chainId`, pinned EAS deployment/version, `schemaUID`, Safe, `safeTxHash`, full-calldata hash, review-policy hash, statement enum, recipient, creation time, expiry, revocable flag, reference UID and salt.
- Sign the official offchain EIP-712 shape with a public local development key. Independently recover the signer and recompute the EAS UID from the pinned SDK algorithm.
- Accept only an exact allowed reviewer, deployment, schema and payload; show the result as “reviewer reports …”. Preserve the full signed bytes for inspection. No wallet request, RPC, indexer, storage or readiness mutation.
- Positive controls: SDK-compatible UID/signature roundtrip; exact chain/Safe/hash/calldata/policy binding; nonexpired and unrevoked lifecycle.
- Refusals: wrong chain or EAS address/version, schema, Safe, transaction hash, calldata/policy hash, recipient, unknown attester, expired statement, matching-attester offchain revocation, malformed/oversized data, cross-domain replay, signature mutation, and missing indexer result. Timestamping may strengthen only “existed by block time”.

Adoption gate: require a concrete independent reviewer/discovery workflow and compare it with a plain versioned EIP-712 review statement carried in Safu’s existing source-evidence path. If EAS does not add interoperable discovery or a lifecycle consumer beyond that signature, do not adopt it.

## Recommendation

**Do not integrate EAS now.** The only defensible experiment is an optional, display-only review statement. A simpler versioned EIP-712 statement bound to `safeTxHash` and Safu’s existing evidence transport provides the same immediate security property without new deployments, indexers, schemas, gas, or trust configuration. Reconsider EAS only when an external attester ecosystem or cross-application discovery is an actual consumer requirement.
