# Native owner writes against an owned chain

The local owned-chain consumer passed on 2026-10-23. Native coordination and the
owner-write compatibility API remain disabled in production. This fixture is
separate from the existing injected API Kit profiles and the historical
synthetic-RPC Worker HTTP qualification. Local execution, CI and production
activation are separate gates.

Run after the pinned workspace dependencies, Core and official Safe contract
artifacts have been built:

```sh
SAFU_NATIVE_OWNED_CHAIN_REPORT=/absolute/fresh/report.json \
  node apps/service/test/native-coordination-owned-chain.fixture.mjs
```

Use the repository's pinned Node and pnpm. The report must be outside the
repository and must not already exist. The fixture uses only public development
keys and owned loopback services. It neither reads personal Cloudflare credentials
nor activates or contacts the production coordinator.

## Concrete consumer

The unmodified installed API Kit 4.2 client uses its normal Node HTTP transport to
the actual local Wrangler Worker and native SQLite Durable Object. Only the local
chain RPC URL is configured. Production gateway translation, signature recovery,
Safe inspection, atomic storage and retention are used without an injected
inspection or SDK fetch replacement.

1. Deploy the pristine official Safe 1.5 singleton and proxy on an owned Osaka
   Anvil, verify their runtime bytecode, and initialize three owners at threshold
   two with Safe nonce zero.
2. Submit one canonical **queued nonce-one** proposal using the first owner's
   genuine typed-data signature. Read its native retained record and checkpoint
   the physical SQLite row, metadata, indexes, rate ledger and cleanup alarm.
3. Create a `remove_owner` Safe self-call through shared Core from the actual
   ordered owner snapshot. Two other owners authorize that governance proposal
   at nonce zero; the test payer sends the transaction. Check the actual receipt,
   `ExecutionSuccess`, nonce one and the remaining two owners at threshold two.
   The service never signs or broadcasts. The retained proposal's nonce is now
   current, avoiding a consumed-nonce explanation for the following refusal.
4. Retry the exact retained signature through API Kit's confirmation method.
   Require the structured 422 `native_confirmation_invalid` response and a fresh
   seven-call Worker RPC inspection showing the changed owners, nonce one and
   unchanged canonical proposal hash. Validate that the two remaining owners can
   still form a Core-validated quorum for that proposal, without executing it.
5. Read the retained record again. Require byte-identical proposal, signature,
   original observation, timestamps and fixed expiry. The authorized refusal must
   consume its normal attempt charge but cannot change the stored row, metadata,
   scope index, SQLite indexes or alarm. Restart the Worker with the same storage
   and require the same physical state and attempt ledger without another RPC
   inspection.

The local test-only Worker checkpoint is opt-in. It reads existing SQLite state
and records a bounded method/path/status ledger; it creates no alternate store,
owner data or production route. The fixture compares actual RPC results with the
owned chain's state at each inspection block. It does not substitute owners or
advance the clock.

## Actual local result

The final serial fixture completed in 1.985 seconds; its bounded parent observed a
natural zero exit in 2.549 seconds without escalation or output overflow. The
unmodified API Kit entry matched the pinned 4.2.0 distribution. Four functional
requests, three read-only checkpoints and four health reads made eleven actual
HTTP requests. The Worker made fourteen real read-only Anvil RPCs: two chain ID,
two block-number and ten contract calls, totaling 2,938 request bytes and 1,890
response bytes. These bytes exclude direct fixture setup and governance RPCs.

The first inspection observed block three, Safe nonce zero, three owners and
threshold two. The owned governance execution succeeded at block four and changed
the Safe to nonce one with two owners and threshold two. The second Worker
inspection independently read that state and the retained proposal's exact hash;
the removed owner's exact retained signature received the structured 422.

Both native detail reads returned the same 965 bytes. The physical retained row,
original queued observation and signature, fixed expiry, revision one, scope
metadata, SQLite indexes and cleanup alarm remained identical across refusal and
Worker restart. Only the legitimate attempt count advanced from two to four and
remained four after restart. All 212 declared runtime/Core/contract inputs stayed
unchanged. All ten observed PIDs and four process groups were absent at settlement;
Anvil exited zero and both direct Wrangler children exited 143 during requested
cleanup. The six nested compiler/workerd exit callback statuses were not observed;
their individual process absence is a separate result.

An earlier attempt failed during initial Worker readiness after ten checks spaced
100 ms apart. It had completed the three setup transactions but made no functional
SDK request or Worker RPC. Child diagnostics were not retained, so slow startup
versus a configuration problem was not established. That failure remains distinct.
The corrected attempt retained bounded, credential-redacted child diagnostics and
spaced the same ten checks 500 ms apart; it did not raise request or time caps.

## Bounds and evidence limits

The separate profile admits four functional requests: SDK proposal, native detail,
SDK confirmation refusal and native detail. Three read-only checkpoint requests
and at most twenty readiness reads are counted separately. Its two inspections
must make exactly fourteen Worker RPC requests, with 8 KiB per request, 16 KiB per
response and 64 KiB aggregate limits in each direction. It permits one governance
execution after three setup transactions, two Worker starts and no SDK retry or
fallback. The 120-second campaign watchdog stops owned child processes; cleanup
retains its three-second TERM and three-second reap stages. The parent must also
bound the whole process and verify child/group settlement. Child output is capped
at 64 KiB each. Direct fixture response reads are capped at 1 MiB each and 4 MiB
aggregate; the SDK's ordinary transport is not claimed to have a separate raw-body
cap. Its actual 201/422 statuses are checked in the Worker ledger.

This is an owned-chain compatibility consumer, not a public provider, production
edge, device-wallet, billed CPU/cost or autonomous-expiry measurement. It does not
establish complete Transaction Service reads, nonce allocation, owner authority
for the coordinator, or native production activation. The original external
held-upload default failure and the separate completed-body Request.signal gap
remain documented in [external ingress qualification](native-external-ingress-qualification.md).

## Experimental executed-detail profile

The separate 26 October 2026 owned execution-detail consumer passed using the
unmodified API Kit 5.0.4 client, real local Worker/SQLite and explicit CLI
attachment. All three Native proposals were admitted before execution. Fresh
reads checked historical threshold one while the same-block end state was two;
a 110-byte fake singleton's matching success event was refused despite a later
official-runtime restoration. CAS conflict, idempotent attachment, preserved
confirmations/expiry and read-only revision stability, SQLite restart and fixture-clock expiry refusal
also passed. Missing or unsupported detail remains 501; this is true-only detail,
not pending/failed-state or current-quorum inference.

Run only after the pinned workspace build, with an operator-acquired manifest for
the exact Homebrew/core Geth 1.17.10 arm64-sequoia binary accepted by the fixture:

```sh
SAFU_NATIVE_GETH_MANIFEST=/absolute/operator-owned/geth-manifest.json \
SAFU_NATIVE_EXECUTION_DETAIL_REPORT=/absolute/fresh/report.json \
  pnpm --dir apps/service exec node test/native-execution-detail-owned-geth.fixture.mjs --execution-detail
```

There is no download or install fallback. The manifest's public bottle checksum
is not a Geth-vendor PGP signature. The fresh loopback chain is 1337 with explicit
path/full/history-state-zero configuration and public development keys. The
production profile and original Anvil campaigns are unchanged.

The accepted run used 18 functional HTTP requests, 157 RPC attempts (57 setup and
100 Worker), nine traces, six readiness calls and three SQL checkpoints. Its
bounds remain 174 total RPC calls, nine traces, 18 functional requests, at most
30 readiness calls, four checkpoints and six children. Work stops after 120
seconds; known-group/stdio cleanup stays inside the derived 156-second total.
The JSON report is capped at 256 KiB and the binary plus owned artifacts and
reserved metadata at 150 MiB, measured observationally rather than by OS quota.
All recorded owned individuals/groups closed. Earlier admission-relay,
Workerd-redirect and report-size failures remain separate from this pass.

This qualifies the explicit owned path-state profile only. It does not establish
a generic remote provider's reconstruction cost, atomic reorg/finality behavior,
historical owner-list/current quorum, production edge or public-chain execution.
Native/API and publishers remain off in production.
