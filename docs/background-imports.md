# Background imports and transaction explanations

Safu imports public transaction records for existing Safe accounts. Its Worker
keeps source credentials and RPC URLs server-side. Import jobs and explanations
have no Safe owner or module authority.

## Pipeline

1. **Import:** a selected or newly imported Safe starts one finite account job.
   The browser receives an opaque object ID and a separate read/cancel capability.
   The Worker requests pending proposals and multisig history from the fixed Safe
   index endpoint. It never follows a source-supplied continuation URL.
2. **Reconstruct:** shared core validation retains every signed transaction field,
   recomputes the canonical Safe hash, and preserves original approval candidates
   and source claims. Importing an approval does not establish current ownership.
3. **Explain:** the job runs the shared, versioned calldata decoder and retains its
   bounded explanation separately. A decoding refusal preserves the source page.
   Details can read a known job's explanation; local decoding remains available
   when the job is missing, expired or unavailable. Neither path changes the proposal.
4. **Review:** opening a pending transaction checks imported signatures and fresh
   Safe state. ABI evidence and directory candidates are display evidence. Safe
   nonce, membership, threshold, hash and supported runtime checks remain separate.
5. **Prepare:** once the current quorum and an already connected fee payer are
   ready, Safu checks execution automatically. Submission independently reinspects
   and simulates again, retaining the existing material-change confirmation.
6. **Approve and send:** wallet permissions, owner signatures and transaction
   submission require explicit user actions. The backend performs no chain write.
   A matching receipt and version-correct Safe event establish inclusion, separately
   from simulation, indexed history and finality.

This separates useful ideas from operator dashboards from their original account,
protocol and infrastructure assumptions. There is no organization-specific parser,
backend signer, authoritative offchain pending queue or hidden signing fallback.

## Job bounds and lifecycle

A job fetches up to ten two-row pages per category: at most forty source records.
Each streamed upstream response is capped at 1 MiB and has an aborting three-second
deadline. The job retains at most 2 MiB, reserves space before a source request,
and stops without evicting earlier evidence when space is insufficient.

Jobs use SQLite-backed Durable Objects and persisted alarms. One page is processed
at a time. A shared coordinator admits at most 32 active jobs and two source starts
per rolling second across the namespace. A persisted lease fences late results;
handler restarts can repeat a read, so normal page count is distinct from source
attempt count. The implementation bounds repeated attempts and retains completed
pages when work stops. Source authentication, quota and availability failures
stop automatically; retry is explicit.

The original job lifetime is ten minutes. Navigation and hidden tabs stop browser
polling while durable work continues. A bounded session store keeps at most 32 job
handles, within 32 KiB, to resume after reload in that tab. A storage failure leaves
an explicit warning and a memory-only handle. It does not persist provider keys,
source pages or signing keys in that handle store.

Clear, account removal and snapshot reset fence browser admission independently
of network cancellation. Cancellation of a known job stops queued work and purges
its retained payload; a small cancelled tombstone rejects late results until
expiry. Other tabs may hold separate jobs, and cancellation can fail: the local
fence remains effective, while unknown or unreachable jobs expire within their
original lifetime. Clearing local snapshots does not erase upstream or onchain data.

Job reads and cancellation require the separate capability in an Authorization
header. It never enters query strings, referrers or application logs. The public
Worker validates network, address, method, query and admission before forwarding
only the supported internal operations. Callers cannot choose source hosts,
provider URLs, private keys or the coordinator object. API responses are not cached.

The catalog advertises job support through a response header, preserving its
existing JSON schema. Production direct-index reads ask older open clients to
reload; local fixtures without a job binding retain the bounded direct reader.
There is no public RPC fallback.

## Independent recovery

Ordinary jobs remain immutable captures. A selected foreground Overview or
transaction list separately refreshes pending through a disposable one-page job
and discovers newer History through a disposable window of at most ten two-row
pages. History stops at its previous successful checkpoint or the actual source
end; a bounded or failed capture keeps the old checkpoint and an explicit gap.
Its browser observer shares one thirty-poll, thirty-second budget across all
pages. Pending can carry an explicit observed-nonce floor; History cannot.
Filtered and discovery offsets never enter ordinary continuation, and the
original capture and its capability are preserved. See
[selected-account synchronization](visible-queue-refresh.md) for cadence, refusal
cooldowns, query identities and remaining qualification gates. Scroll continuation
reads the ordinary job's next page. Clear suppresses automatic importing until
the user explicitly resumes it.
Canonical files, CLI inspection, exact-receipt recovery and onchain publication
reconstruction remain independent paths. A source outage does not remove saved
Safe aliases or make already retained transaction bytes unavailable.

These limits bound work rather than prove source completeness, provider entitlement,
Cloudflare invocation CPU, global account spending or a security audit. The service
retains its 250 ms CPU budget. Local Worker and browser tests, CI, production rollout,
physical wallet tests and public-chain execution are separate evidence gates.

## Next: durable imported evidence

The job already uses durable SQLite, but its ten-minute expiry removes that job's
server-side payload. Browser snapshots currently provide the longer-lived copy.
A D1 evidence archive is the next proposed slice: reopening a configured Safe
after browser loss or job expiry should recover the same imported transactions
and explanations without another Safe-index request.

Keep immutable capture identities and capture-local cursors; do not merge offset
pages from different observations. Store canonical proposals separately from
changing source claims and decoder-versioned explanations. Recovered approvals
still require cryptographic checks and fresh Safe inspection. Cancellation,
archive deletion, late-write fencing, retention and global storage admission need
explicit semantics and actual local D1/Worker restart tests before deployment.

This archive would initially contain imported public-source evidence only. Local
private drafts, signature files and account names are not uploaded automatically.
Wallet-linked private workspace synchronization needs its own explicit model.
No D1 database or archive migration is provisioned by the current implementation.
