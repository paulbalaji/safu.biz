# Native owner writes against an owned chain

The local owned-chain consumer passed on 2026-10-23. Native coordination and the
owner-write compatibility API remain disabled in production. This fixture is
separate from the existing injected API Kit profiles and the historical
synthetic-RPC Worker HTTP qualification. Local execution, CI and production
activation are separate gates.

The later [owned upstream Send client qualification](safe-client-qualification.md#fresh-narrow-ordinary-send-client--5-november-2026)
covers desktop and fresh narrow SDK creation with independent Core/Safe hash
comparison, but no signing or execution. Its controlled loopback gateway is not
the actual Worker/SQLite consumer below; neither result upgrades the other's scope.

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

### Executed inner-failure consumer

The executed-detail path distinguishes a canonical Safe inner failure from an
unexecuted or unknown transaction. A single recognized `ExecutionFailure` for the
exact proposal returns `isExecuted: true` and `isSuccessful: false` only after the
same entry-runtime, transaction-context and repeated canonical receipt checks.
Outer reverts, unavailable or conflicting outcome evidence remain unsupported.
A handled inner VM fault is allowed only with that matching failure outcome;
reported success retains the no-fault trace gate and outer trace errors refuse.
A separate collector-failure flag and complete entry witness are required, so
witness/database or step-limit errors cannot be accepted as an inner failure.
The CLI execution-success assertion stays success-only; historical confirmations
never become current owner or execution authority.

An optional source consumer uses `--execution-detail-inner-failure` in place of
`--execution-detail`. It admits the proposal before execution and uses a genuine
Safe self-call to `changeThreshold(0)` with explicit `safeTxGas: 100000`: the
outer transaction succeeds, the Safe emits failure and consumes nonce zero,
and the threshold remains two. The ordinary API Kit detail must preserve that
failure across attachment, read and SQLite restart. The existing successful
same-block threshold and fake-singleton refusal cases remain in this mode.

Its two additional fixture-only state reads declare setup76/total176 RPC attempts;
the default profile stays setup74/total174. Both retain Worker100 RPC, nine traces,
18 functional HTTP requests and all per-proof, gas, time, payload, process and
disk limits. This source scenario has separate run records; the dated successful
consumer above does not qualify it. Production remains disabled and the owned
profile remains Safe1.5 on chain1337; Safe1.3 and remote-provider qualification
are separate work.

The separate 26 October 2026 inner-failure consumer passed with the real local
Geth, Worker, SQLite, CLI reference attachment and unmodified API Kit 5.0.4.
The Safe emitted the matching failure event with an outer success receipt,
consumed nonce zero and retained threshold two. API Kit returned executed true
and success false before and after restart. The successful same-block threshold
case, fake entry-runtime refusal, attachment CAS, authentication, duplicate
attachment and fixed-expiry refusals also passed. The shared CLI success
assertion rejected the failed receipt; this is separate from running an actual
CLI execute command against that failure.

The run used 163 RPC attempts: 63 setup and 100 Worker, including nine traces,
with 18 functional HTTP requests and 21 local transactions. The actor completed
in 5,146 ms and the outer supervisor in 6,106 ms. All six recorded child groups
and the supervisor group closed. These are local profile results, with the same
production and provider qualification limits described above.

### Separate experimental SafeL2 1.3 profile

The explicit local profile `owned-geth-path-safe130l2-v1` selects the pinned
GnosisSafeL2 1.3.0 and GnosisSafeProxy runtimes. It does not infer a release from
proposal text or fall back between versions. Ordinary Native profiles and the
existing 1.5 success and inner-failure modes keep their behavior.

The optional owned fixture flag `--execution-detail-safe130l2` exercises a real
unindexed `ExecutionFailure` and `ExecutionSuccess`, exact entry runtime and
threshold/nonce storage, same-block threshold change, and a matching legacy event
from an unsupported singleton. Its original admission, CLI reference attachment,
API Kit 5.0.4 reads, CAS, restart, fixed seven-day retention and refusal checks
remain in place. The strict CLI execution-success assertion stays success-only.

The first local run refused its final report because the expanded legacy evidence
exceeded the unchanged 256 KiB report cap; it did not produce an accepted runtime
report. The corrected consumer retains all full signed transaction bytes in the
RPC ledger and all raw receipts. Its transaction summaries record calldata
length and hash instead of duplicating input data from the signed envelopes.
The existing 1.5 report shape is unchanged.

The separate 26 October 2026 run passed with real local Geth, Worker, SQLite, CLI
reference attachment and unmodified API Kit 5.0.4. The released 1.3 ABI decoded
both unindexed outcomes: outer success with inner failure for the basic Safe,
and a successful retained transaction whose entry threshold was one and end
threshold two. The fake singleton's matching legacy event still refused. CAS,
authentication, duplicate attachment, restart, fixed-expiry and pending-read
refusals remained in place. This does not establish current owners or quorum.

The run used 161 RPC attempts: 61 setup and 100 Worker, including nine traces,
with 18 functional HTTP requests and 21 local transactions. The actor completed
in 4,694 ms and its supervisor in 5,794 ms. All six child groups and the supervisor
group closed. The 208,981-byte report fits the existing 262,144-byte cap. Separate
offline checks decoded all 21 preserved signed envelopes and matched calldata
lengths and hashes, transaction hashes, nonce, gas and target. Both raw outcomes
matched the pinned released ABI with one topic, 64 data bytes and zero payment.

The finite envelope remains 76 setup plus 100 Worker RPC attempts, nine traces,
18 functional HTTP requests, 21 transactions and six child processes. The
500,000 proof gas, 6,000,000 setup gas, time, byte and 150 MiB disk bounds are
unchanged. This explicit loopback qualification does not qualify a remote
provider, current owners/quorum, finality, pending lists, next nonce or production
activation.

### SafeL2 1.3 current-info consumer

The optional `--safe-info-safe130l2` mode uses the pinned official GnosisSafeL2
1.3.0 and GnosisSafeProxy artifacts on owned Anvil chain 31337, with unmodified
API Kit 5.0.4 and real local Worker/SQLite transport. It does not use a Geth
execution profile or trace RPCs. The original Safe 1.5 default,
confirmation-history and `--safe-info` modes retain their behavior.

Build the pinned workspace, Core and official artifacts before running:

```sh
SAFU_NATIVE_OWNED_CHAIN_REPORT=/absolute/fresh/report.json \
  node apps/service/test/native-coordination-owned-chain.fixture.mjs --safe-info-safe130l2
```

The 27 October 2026 local run passed. It admitted a queued nonce-one proposal
before two other owners executed nonce-zero removal of its signer. The released
1.3 ABI verified the matching successful governance receipt. Direct chain state
and ordinary SafeInfo showed nonce 0 to 1, owners three to two and threshold two.
Retrying the exact removed-owner signature received 422 from fresh inspection
while the retained proposal nonce was current. SafeInfo before, after and after
restart preserved exact identities and all nine DTO fields. `getNextNonce`
stopped at the dependent pending-list 501, with its internal info 200 and pending
501 recorded independently. No queue coverage, nonce allocation, current quorum
or execution authority follows from those observations.

The run used nine functional HTTP requests, 82 Worker RPC calls, three read-only
checkpoints and four deployment/setup/governance transactions. Four SafeInfo
observations used 17 RPC calls each; the two admission inspections used seven
each. Per-body and aggregate limits, the 20-readiness ceiling, 120-second
watchdog and bounded child cleanup remain unchanged. Retained evidence, fixed
expiry, indexes and alarm survived refusal and restart. The supervisor completed
in 5,863 ms. A separate original Safe 1.5 current-info run also passed.

Production Native/API routes and publishers remain disabled. This local result
does not qualify a public provider, physical wallet, finality, complete pending
or history lists, or production activation. The earlier Geth historical
execution-detail qualification remains a separate result.

### Retained-list CLI against owned SafeL2 1.3

The optional `--safe-info-safe130l2-native-list` fixture keeps the existing
owned Anvil chain 31337, official SafeL2 1.3 artifacts and ordinary API Kit 5.0.4
checks. It adds three real compiled `native-list` CLI invocations: before owner
removal, after removal and after the same SQLite Worker restarts. Each explicitly
requests nonce at least one and limit one, earning one authenticated loopback GET with no RPC,
retry or automatic next page. Shared Core parses the exact retained metadata.
The unchanged record, hash, nonce one, historical confirmation count, revision and
fixed seven-day expiry are compared with the real SQLite checkpoints. The
former-owner 422 and `getNextNonce` info 200 / pending 501 checks remain required.
This does not turn retained coverage into pending, current-owner or quorum proof.

```sh
SAFU_NATIVE_OWNED_CHAIN_REPORT=/absolute/fresh/report.json \
  node apps/service/test/native-coordination-owned-chain.fixture.mjs --safe-info-safe130l2-native-list
```

The 27 October 2026 local run passed with three actual compiled CLI processes
against the real Worker and SQLite. Each returned the same retained candidate
through owner removal and restart. The three exact CLI JSON outputs totaled
1,503 bytes; their GETs added no RPC calls. Source and saved-result review passed.
The final formatted profile completed under its supervisor in 2,887 ms. The
original SafeL2 1.3 current-info profile passed separately in 2,292 ms. Required
checks passed again; release CI remains separate.

Its limits are twelve functional HTTP requests (the original nine plus three CLI
GETs), 82 Worker RPC calls, no traces, three checkpoints and four unchanged
contract transactions. It owns six direct children: Anvil, two Worker starts and
three Node CLI processes. Each CLI has a 15-second completion limit and the
existing 64 KiB combined child-output cap; all stdout totals at most 192 KiB.
The fixture still has its 120-second watchdog and existing bounded cleanup,
readiness, RPC/body/aggregate and source-snapshot limits. The 22 actual compiled
CLI leaves (eleven modules and eleven maps), entry and source helpers are hashed
before and after; no private signing key is passed to CLI children. The existing
four modes and their budgets remain unchanged. No production route or publisher
is enabled, and no public provider or wallet is used.

### Geth current-info and historical-detail consumer

The optional `--execution-detail-safe130l2-current-info` fixture mode passed an
owned run on 27 October 2026. It preserves the existing execution-detail modes and adds
one ordinary API Kit 5.0.4 SafeInfo GET on the same owned Geth chain and SafeL2
1.3.0 account used by historical detail. Real nonce-zero and nonce-one threshold
changes leave current nonce two and threshold two, while the previously executed
transaction still requires its canonical entry threshold one. All nine current
DTO fields, seventeen real RPC responses, released proxy/singleton code and one
opening/closing block identity must agree. This current snapshot cannot authorize
execution or replace historical evidence.

After the existing build and binary-manifest qualification, run:

```sh
SAFU_NATIVE_GETH_MANIFEST=/absolute/qualified/geth-manifest.json \
SAFU_NATIVE_EXECUTION_DETAIL_REPORT=/absolute/fresh/report.json \
  node apps/service/test/native-execution-detail-owned-geth.fixture.mjs --execution-detail-safe130l2-current-info
```

This separately named mode permits nineteen functional HTTP requests, 117 Worker
RPC calls and at most 193 total RPC attempts (76 setup plus 117 Worker). Existing
success/failure modes retain their 174/176 ceilings. Nine traces, 21 transactions,
four checkpoints, six direct children, physical-two RPC concurrency with two
waiters, the 120-second watchdog, original cleanup and byte/disk limits stay
unchanged. The bridge admits code/storage reads only during the exact bounded
current-info phase and for its known addresses, slots and block.

Setup receipt reads treat only Geth's exact `-32000` transaction-indexing-pending
response as not yet available, within the existing four-attempt receipt poll.
The raw response remains in the ledger. All RPC, receipt and time limits stay
unchanged; Worker receipt errors and other failures remain refusals, and no
transaction is resubmitted. The first owned attempt stopped at this setup race
before reaching the new current-info read; that failed report is preserved.

The full new RPC responses, HTTP response and decoded nine-field DTO are retained
in one create-only `current-info-wave.json` capped at 128 KiB. Its descriptor and
explicit inline/sidecar RPC counts are recorded in the existing report; the
sidecar counts toward the existing 150 MiB disk limit. The 256 KiB report cap is
unchanged, and existing RPC rows, all signed wire bytes, receipts and traces are
preserved. SDK pending, unsupported/fake detail and expiry refusals, CAS/restart
and fixed-retention checks remain required. No public provider, complete queue,
next-nonce, finality, physical wallet or production activation is qualified by
this local profile.

The successful current-info run used nineteen functional HTTP requests, 117 Worker
RPC attempts and 63 setup attempts (180 total), nine traces, 21 transactions and
three checkpoints. Six direct children closed. Its report was 212,633 bytes; the
65,479-byte sidecar retained all seventeen raw current-info responses and the
432-byte SDK HTTP response. The RPC ledger partition was exact: 163 inline rows
plus seventeen sidecar rows. Current nonce two and threshold two matched all
nine DTO fields and the independent runtime, storage, call and header oracles;
historical entry threshold one remained distinct. The original SafeL2 1.3
profile passed separately with eighteen HTTP requests, 100 Worker and 59 setup
attempts, nine traces, 21 transactions, three checkpoints and a 208,376-byte
report. No mode limits were raised.

The first attempt failed on Geth's receipt-indexing response before any Worker
request or current-info read. Its failed report remains separate. The narrow
setup-only pending-response normalization was source-checked against that
packet's exact hash and Geth log; neither successful run encountered this error,
so they do not establish dynamic coverage of that guard. Independent raw-result
review and final CI are separate delivery gates. Production Native/API routes
and publishers remain disabled.

### Owned concurrent confirmation qualification

The optional `--concurrent-confirmations-safe130l2` mode passed on 27 October
2026 using owned Anvil chain 31337, official SafeL2 1.3.0 artifacts, real Worker
HTTP/SQLite and unmodified API Kit 5.0.4. Two owner confirmations overlapped. A
barrier paused exactly their first two chain-ID requests before forwarding them
to Anvil, for at most one second; a third valid request returned exact
`native_busy` 429 with no additional RPC. This qualifies the controller
active-request boundary, separately from the
store's admission-busy guard. Chain observations and owner state were not injected.

All three existing SQLite checkpoints retained three owner signatures, revision
three, one 1,715-byte canonical record, original creation time, fixed seven-day
expiry and accounted bytes. The first SQL-observed alarm followed the merges and
remained unchanged afterward; no earlier alarm observation is claimed. Actual
owner removal still returned exact former-owner 422. Following the existing
Worker restart, two exact retries from owners who remained current were
idempotent. A Core-validated different signature from the same current owner
returned exact `native_confirmation_conflict` 409. SDK confirmation-history reads
after merge, after removal plus restart, and after retries/conflict retained all
three historical signatures. These are admission-time records, not current
quorum or execution authority. The existing eight-row HTTP journal per Worker
lifetime remained bounded: eight requests before restart and five afterward.
Rate-attempt counters advanced while the retained record remained unchanged.

The successful run used thirteen functional HTTP requests, 49 Worker RPC
attempts, three SQL checkpoints, four original contract transactions and three
direct children, which closed. Request and response RPC bodies totalled 10,298
and 6,598 bytes. Physical RPC HTTP peaked at five within the new profile's bound
of eight for two existing product inspection slots; no product slot or forwarding
queue was added. Its report retained all 49 raw RPC response bodies and occupied
114,259 bytes within the declared 1 MiB cap. The separate original SafeL2 1.3 info profile
also passed: nine functional HTTP requests, 82 Worker RPCs, three checkpoints and
four transactions, with its original limits and shape. Its report occupied
317,167 bytes. The selected Root reader separately enforces a 1 MiB report bound.

The new mode retains the 120-second watchdog. Only this profile reuses the
existing Safe-info RPC envelopes: 128 KiB request aggregate, 512 KiB response
aggregate and 64 KiB individual response. Default profiles keep their existing
64 KiB aggregate limits. Three decoded history objects are bounded to 4 KiB each
and 12 KiB total; packet bodies remain 1 MiB each and 4 MiB aggregate, which does
not count every SDK raw response byte. Original signing, authority, quotas,
deadlines and cleanup remain unchanged. A named CI step now runs this local
consumer. Independent saved-result review and final CI remain separate delivery
gates; production Native/API routes and publishers remain disabled.

### Owned consumed-nonce refusal gate

The optional `--execution-detail-safe130l2-consumed-nonce` mode passed an owned
run on 27 October 2026. It reuses the official SafeL2 1.3.0 owned-Geth execution profile, including
the real nonce-zero failing Safe self-call, explicit gas, canonical inner-failure
event, consumed nonce one and unchanged threshold. The original signer remains
a current owner; retained signatures do not become fresh admission authority.

Two ordinary unmodified API Kit 5.0.4 POSTs returned exact 422
`native_confirmation_invalid`: an exact-signature confirmation after the mined
failure and an exact proposal retry after the existing normal SQLite restart.
Each fresh seven-RPC wave records the canonical proposal hash,
supported version, threshold two, all current owners including the signer, and
a nonce greater than proposal nonce zero (one first, two after restart). Raw
request bodies, fixed error responses and all fourteen RPC response texts, hashes
and byte counts are retained within explicit new-mode diagnostic bounds. No
inspection or SDK transport is injected; no hidden retry/fallback is allowed.

The original SQL checkpoints show only the two already expected execution
reference mutations, preserving proposal/confirmation bytes, timestamps, fixed
seven-day expiry, scope/byte accounting and the first checkpoint's alarm. The
post-restart checkpoint remains exactly the attached state after the second
refusal. Attempt/rate counters may advance. Existing verified historical detail
continues to mean executedtrue/successfalse; pending501, fake-runtime refusal, CAS,
expiry, CLI success-only assertion and all runtime/context fences remain. This
gate tests write freshness; it does not repair or qualify App polling, complete
pending/history discovery, next nonce, atomicity, finality or production activation.

The optional mode alone permits20 functional HTTP calls and114 Worker RPCs;
76 setup RPCs leave a190 total ceiling. It keeps9 traces,21 existing contract
transactions,6 direct children, the4-checkpoint ceiling(existing actual3),
120-second actor/156-second total/170-second Root allocation,256KiB report and
150MiB disk ceilings, physical2 RPC slots plus2 waiters, and every existing
per-proof/context/gas/payload/byte limit. The fourteen response-row diagnostics
are additionally capped at32KiB encoded rows; each of two captured SDK request
bodies is capped at4KiB and each fixed response at1KiB, counted inside existing
HTTP/report/disk budgets. There is no sidecar, report-cap increase, new transaction
or child. All original modes and their 174/176/193 ceilings are unchanged.

The new run used twenty HTTP requests, 114 Worker and 62 setup RPC attempts
(176 total), nine traces, 29 receipt calls, three SQL checkpoints, 21 local
transactions and six direct children. Physical RPC peak was two, queued peak was
two and no queued work remained. The saved report is 223,243 bytes, including
8,010 bytes of the fourteen response-row diagnostics, within the original 256 KiB
ceiling. A separate original SafeL2 1.3 profile passed with eighteen HTTP requests,
100 Worker and 62 setup RPC attempts (162 total), the same trace/receipt/checkpoint/
transaction/child counts and a 209,031-byte report. The first SQL-observed alarm
and fixed expiry remained unchanged; rate attempts are deliberately separate.
Independent saved-result review passed, including the fourteen raw ABI responses,
both SDK request/error bodies, SQL accounting, saved traces and signed-transaction
field joins. It does not independently replay cryptography or prove finality.
The new run also exercised the existing receipt-indexing handler once: an exact
141-byte `-32000` response, “transaction indexing is in progress”, was followed by
a successful receipt poll for the same transaction hash without resubmission.
The original run had no such marker. Both runs include four setup connection
attempts without a response; all 114 new-profile Worker RPCs returned HTTP 200.
Final source/CI gates remain pending. This Mac arm64 Geth qualification is separate
from the Linux CI consumers; no unsupported cross-platform CI command was added.

### Owned retained-list continuation and stale-cursor qualification

The optional `--retained-list-pagination-safe130l2` profile passed an owned run
on 27 October 2026, separately from the original native-list regression. It uses
the existing Anvil chain 31337, pinned official SafeL2 1.3 artifacts, ordinary
API Kit 5.0.4 owner admissions and actual compiled `safu native-list` processes
against the real local Worker and SQLite. No production endpoint changed.

Three retained identities include two different hashes at nonce two and the
original nonce-one record. Two explicit CLI pages establish descending nonce and
ascending hash tie order. A genuine current-owner confirmation merge advances
revision three to four; the old continuation returns HTTP 409 without RPC or
retry. After the Worker restarts against the same SQLite state, three explicitly
requested fresh pages exhaust those identities, while the old cursor still
refuses. Three SQL checkpoints export all three full records under a test-only
mode flag; other modes retain their existing two-row export. Canonical fields,
original confirmations, record bytes, fixed seven-day expiry, indexes and the
first observed post-merge alarm survive reads, refusals and restart.

The SDK pending call supplies an explicit nonce-one filter and returns 501
without an info read or chain RPC. Coverage remains `retained-native-records`.
This does not establish pending/executed classification, complete Safe or imported
history, next-nonce suggestions, App polling, current-quorum authority, public
provider behavior or production readiness. The profile performs only the three
existing singleton/proxy/setup transactions and four seven-RPC admission waves;
it does not repeat owner removal or consumed-nonce execution qualification.

The new run passed thirteen functional HTTP calls, 28 Worker RPCs, three SQL
checkpoints, three setup transactions and ten direct children: Anvil, two Worker
starts and seven compiled CLI invocations (five successful pages and two expected
409 refusals). The unchanged eight-row HTTP journal splits 8+5 across Worker
lifetimes. SQL rate charges are 8/11/12; the gateway 501 adds no charge. Physical
RPC concurrency peaked at four and ended at zero. Aggregate RPC request and
response bodies were 5,886 and 3,918 bytes. CLI stdout totalled 3,421 bytes;
the complete report was 130,291 bytes. The original profile separately passed
twelve HTTP calls, 82 Worker RPCs, three SQL checkpoints, four setup/owner-removal
transactions, six children and three CLI invocations; its report was 335,387
bytes. Both completed with unchanged source inputs and no reported cleanup errors.
Independent saved-result review passed, including all 28 raw RPC responses,
three complete SQL records, CLI page/refusal outputs and eighteen recorded process
identities. Raw query/header/error-body and cryptographic replay limits remain
explicit.

Each CLI invocation makes one GET with the existing ten-second HTTP, 64 KiB
transport and fifteen-second child bounds. New-mode stdout is additionally capped
at 4 KiB per child and 32 KiB aggregate, stderr at 1 KiB and cursor files at 2 KiB.
Existing RPC envelopes remain 64 KiB aggregate request, 64 KiB aggregate response
and 16 KiB per response, with at most four simultaneous RPC requests. The
120-second actor, 170-second Root supervisor, packet and cleanup limits remain.
A new-mode-only 1 MiB report guard includes all 28 raw RPC response bodies,
bounded CLI outputs and SQL records. Method/path/status journal evidence and
CLI stderr establish the refusals; they do not independently capture raw query
strings, headers or the 409 response body. Health/setup traffic remains separate.
All other modes retain their limits and behavior.

Run through the existing supervisor with a fresh report path:

```sh
SAFU_NATIVE_OWNED_CHAIN_REPORT=/absolute/fresh/report.json \
  node apps/service/test/native-coordination-owned-chain.fixture.mjs --retained-list-pagination-safe130l2
```

Separately run the original `--safe-info-safe130l2-native-list` regression.
A named CI consumer now includes the new profile. Source and merged-main checks,
owned evidence, deployment and production activation remain distinct gates.
Native coordination and owner API remain disabled in production.

### Owned native-get complete-record qualification

The optional `--safe-info-safe130l2-native-get` profile uses genuine official
SafeL2 1.3.0 on owned Anvil 31337, API Kit 5.0.4, the real local Worker and SQLite.
Three normal compiled CLI reads recover the same retained record before owner
removal, after the removed owner's fresh write returns 422, and after Worker
restart. Each complete proposal, historical confirmation, timestamp and fixed
expiry matches the corresponding SQL record. Raw compact CLI stdout equals that
record plus a newline.

The 27 October 2026 local run passed twelve functional HTTP calls, 82 Worker RPCs,
three SQL checkpoints, four setup/governance transactions and six direct children.
The three GETs added zero RPCs and emitted 966 bytes each, 2,898 bytes total. The
same historical signer remains visible after removal; it is not counted as a
current owner or quorum. No execution reference was attached: its absence was
compared, while a present-reference roundtrip remains separate unit coverage.
The SDK next-nonce consumer still receives info 200 followed by pending 501;
no pending queue or suggested nonce is fabricated.

The original native-list profile separately passed twelve HTTP calls, 82 RPCs,
three SQL checkpoints, four transactions and six direct children. Pagination
separately passed thirteen HTTP calls, 28 RPCs, three checkpoints, three
transactions and ten children. All three runs preserved their source inputs and
reported no cleanup failures. Independent actual review, CI and release delivery
are separate gates.

The 64 KiB combined child-output, 192 KiB aggregate CLI-stdout, zero-stderr,
15-second child, 120-second fixture and 170-second outer limits are unchanged.
The actual record must fit the child-output bound before launch; the final report
is capped at 1 MiB. Saved CLI bytes are not an independent HTTP wire/header or
transport-settlement measurement.

The CLI now has twelve JavaScript modules and twelve maps. The forced build
verified the exact 24-file set and eighteen unchanged existing files; only the
index and HTTP helper pairs changed alongside the new native-get pair. The old
list and pagination controls retain their behavior with the new module census.
Historical qualification records retain their original counts.

Run with a fresh report path:

```sh
SAFU_NATIVE_OWNED_CHAIN_REPORT=/absolute/fresh/report.json \
  node apps/service/test/native-coordination-owned-chain.fixture.mjs --safe-info-safe130l2-native-get
```

This owned profile does not qualify production transport, current authority,
execution or complete Transaction Service compatibility. Production Native/API
routes and publishers remain disabled.

## Owned post-commit response-loss qualification

The separate 28 October 2026 local profile passed with unmodified API Kit 5.0.4,
its normal Node HTTP transport, the actual local Worker and SQLite, and official
Safe 1.5.0 on owned Anvil 31337. It qualifies an ambiguous REST write followed by
explicit SDK recovery; it does not qualify SDK caller cancellation.

After admitting a queued nonce-one proposal, an owned REST client posts a second
owner's genuine confirmation. A test-only Worker hold starts only after the real
gateway returns 201. Before resetting the owned client socket, the fixture reads
the committed Native record and physical SQL row: both confirmations are present,
revision is two, and the proposal, original confirmation, timestamps, fixed expiry,
indexes and alarm are preserved. The complete request upload precedes the reset;
the client sees ECONNRESET without an HTTP status or body. The finite hold is
explicitly released before its two-second safety deadline.

Exactly one explicit API Kit confirmation retry returns the same signature. An
independent REST retry returns 201 and the exact 148-byte compact signature body,
with application/json, no-store and nosniff headers and no redirect, alternate
signature or deadline headers. Restarting the Worker preserves the committed
1,340-byte Native record, two historical confirmations and revision two. Normal
API Kit confirmation history agrees with that retained record. Retry/read attempts
consume their ordinary charges without duplicating confirmations or extending
retention; historical approvals do not establish current execution authority.

The fixture completed in 2,716 ms and its bounded parent in 4,117 ms. It used eight
functional HTTP attempts, 28 Worker RPC reads in four seven-read waves, three SQL
checkpoints and three owned children. Readiness and test-control requests are
counted separately. Observed RPC concurrency peaked at four and settled at zero.
The original default profile separately passed four functional HTTP requests,
fourteen Worker RPC reads and three SQL checkpoints with the same qualified test
sources. Required local checks passed after test-only lint corrections; the
initial failed check remains separate from the corrected pass. Both runs retained
their source pins and reported no cleanup failures. Fresh named settlement checks
found each fixture leader and its three recorded child leaders/groups absent;
this is not a global process-absence claim.

Run after the pinned workspace build with a fresh external report path:

```sh
SAFU_NATIVE_OWNED_CHAIN_REPORT=/absolute/fresh/report.json \
  node apps/service/test/native-coordination-owned-chain.fixture.mjs --post-commit-response-loss
```

The opt-in profile retains eight functional attempts, 28 Worker RPCs, three SQL
checkpoints, three children and the 120-second fixture deadline. Its one response
hold is bounded to two seconds, state probes to four and explicit release to one;
all readiness, control, checkpoint and functional requests share a forty-request
inbound ceiling. Raw REST response bodies are streamed with 4 KiB per response
and 8 KiB aggregate bounds; the final report is capped at 1 MiB. Decoded SDK
outputs do not establish a separate cap on all SDK wire bytes. Other profiles,
production routes and activation settings retain their behavior.

This is owned local REST response-loss and explicit SDK recovery evidence. It
does not establish Request.signal propagation, an aborted SDK caller, public
transport, physical-wallet behavior, execution authority or complete Transaction
Service semantics. CI, release and activation remain separate gates. Production
Native/API routes and publishers remain disabled.
