# Storage costs and spend protection

This assessment records pricing checked on 2026-10-18 and the remaining workload
measurements. It is not a claim about an invoice or a completed migration.

## Current consumer

The production service uses a SQLite-backed `SafeImportJob` Durable Object for
finite import jobs and global admission. Job state lives under one KV key and
admission under another object; no D1 binding is configured. SQLite-backed KV
operations are still metered as SQL rows. The separately held retained archive
has not been activated. These consumers need separate cost measurements.

## Compared pricing

[Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)
includes 25 billion read rows, 50 million written rows and 5 GB-month on Workers
Paid. Overage is $0.001 per million reads, $1 per million writes and $0.20 per
GB-month. Requests and active-object duration are additional dimensions. Alarms
and deletion also contribute work. Included allocations are account-wide, not a
per-Safu allowance or a spending cap.

[D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) has the same
row-read/write allocations and rates. The relevant risk is work amplification:
[rows scanned](https://developers.cloudflare.com/d1/best-practices/use-indexes/)
can greatly exceed rows returned, while indexes add write work. A small audience
alone does not establish a cheap query workload. The social-media bill does not
establish its underlying cause or Safu's likely costs.

[PlanetScale's current catalog](https://planetscale.com/pricing.md), based on
AWS us-east-1, lists Postgres PS-5 at $15/month for one primary and two replicas,
or $5/month for a single node. Each PS-5 node has 1/16 vCPU and 512 MiB. The
replicas provide availability; their memory is not combined primary capacity.
Region, disk, backups, egress and optional pooling affect total cost. Keeping
Workers while adding Postgres adds a database charge rather than replacing every
Cloudflare charge. No paid database has been provisioned for this comparison.

Postgres is a candidate for larger shared history, cross-Safe queries and durable
application data. Decide from actual consumers and failure/latency measurements;
avoid duplicating the same durable records across backends without a migration
or authority boundary that requires it.

## Configured protection

An account-wide $50 usage-spend email alert is enabled and verified through an
API readback; the existing $10 early warning is preserved. Recipient details and
account identifiers remain outside this public repository. No email-delivery test
or actual threshold crossing is claimed.

[Cloudflare budget alerts](https://developers.cloudflare.com/billing/manage/budget-alerts/)
are informational and reset each billing period. They do not stop traffic or cap
usage, and fixed subscriptions are outside usage-spend thresholds. A $50 alert
therefore does not establish a $50 all-in maximum. The current 250 ms Worker CPU
limit bounds individual invocation CPU, not monthly requests or total spending.

## Next measurements and decision

1. Obtain actual product-level billable usage for the personal account; record
   billing period, freshness and missing access explicitly. Keep private billing
   data outside Git and do not extrapolate an unavailable reading as zero.
   The current CLI login can manage notifications, but both documented billable-
   usage read endpoints returned 403 on 2026-10-18. A later owner-provided dashboard
   snapshot shows low usage and no current cost-driven reason to migrate. It is a
   selected-products snapshot, not a full invoice or Safu-only attribution; keep
   those private figures outside Git. Savings remain unmeasured. This is separate
   from the successful alert readback.
2. Count job/admission requests, reads, writes, alarm changes, active-object time,
   retained bytes, R2 operations and Worker CPU for normal import, resumed import,
   repeated visits, backfills and adversarial rejected work. Include retries and
   cleanup. Separate local elapsed time from provider-billed CPU/duration.
3. Inspect real retained-archive query plans and indexes against representative
   bounded data. Preserve existing input, concurrency, retention and cleanup caps.
4. Compare equivalent Postgres operations, regional round trips, connection
   pooling, bounded transaction time, failover/retry semantics, backup restoration
   and egress. Include the smallest plan's primary capacity rather than aggregate
   cluster resources. Do not provision recurring resources merely for research.
5. Design spend enforcement separately: an explicit budget scope, metering lag,
   conservative work allowances and an emergency admission pause with offline
   recovery. Account-wide email cannot enforce this. Denied requests, existing
   storage and unrelated account products can still cost money; do not promise an
   exact global cap unless a provider enforces it.

Migrate only when this comparison demonstrates a useful cost, capability or
operational improvement and the migration has reviewed integrity/recovery checks.
