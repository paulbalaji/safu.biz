# Public evidence access and independent indexing

Status: design target, not an enabled public bucket or a qualified production
index. Existing publication and retained-backend activation gates still apply.

Safu's normal experience should discover shared transactions and approvals
automatically. Anyone running another instance should be able to fetch the same
public evidence, rebuild its index and use verified files or snapshots to
bootstrap. The hosted database is a derived view, not the only copy of the data.

## Smallest useful public surface

- Immutable objects hold canonical proposal bytes, original approval bytes and
  their source evidence, with versioned schemas and content hashes.
- Prebuilt, bounded manifests identify available objects and incremental progress.
  Discovery must not depend on an expensive bucket-wide list operation per reader.
- A bounded read API provides account and exact-transaction lookup. Bulk bootstrap
  uses compressed snapshot objects and incremental manifests instead of thousands
  of individual API or database reads.
- A self-hosted instance verifies schemas, hashes and signatures while ingesting.
  It preserves source identity and coverage, then obtains current Safe state
  independently before approval or execution.

Only records intended for public sharing belong on this surface. Unpublished
private drafts, wallet sessions, provider credentials and browser preferences do
not. Public reads must not allow uploads or turn arbitrary cache misses into RPC
calls, scans or background jobs. A received handoff can seed locally verified
evidence; importing it does not itself authorize public publication.

The existing full-payload onchain publisher provides one independently recoverable
availability mode. A gasless offchain sharing mode needs its own explicit
publication, replication and retention policy before becoming the normal path.
An object hash, signature or signed manifest authenticates claims about bytes;
it cannot make unavailable bytes retrievable or establish complete history.

## Storage and delivery

R2 Standard is the initial candidate because public Internet egress is free.
The published monthly allowance is account-wide: 10 GB-month of storage,
one million Class A operations and ten million Class B operations. Beyond that,
published rates are $0.015/GB-month, $4.50/million Class A operations and
$0.36/million Class B operations. These are list prices checked on 18 October
2026, not a Safu bill or a guarantee of unused allowance.
See [R2 pricing](https://developers.cloudflare.com/r2/pricing/).

Use a custom domain for production delivery, with explicit JSON cache rules.
Immutable content-addressed objects can be cached for a long time; changing
manifests need bounded freshness and validators. The `r2.dev` endpoint is for
development and does not provide the production caching/WAF features.
See [R2 public access](https://developers.cloudflare.com/r2/buckets/public-buckets/)
and [R2 caching](https://developers.cloudflare.com/cache/interaction-cloudflare-products/r2/).

Public delivery still incurs storage and origin operation costs. Worker-backed
queries also incur Worker costs. Measure cache hit/miss behavior, requests per
bootstrap, object writes and retained bytes before activation. Bound API queries,
object sizes, ingestion and cache keys; do not advertise a global hard spend cap
that has not actually been configured and verified.

## Acceptance

Start an empty independent instance with the original application/database
unavailable. Rebuild the same published proposals and approvals from the declared
public sources, then repeat from a checked bootstrap plus incremental sync.
Exercise restart/resume, overlapping pages, missing/corrupt objects, stale
manifests, reorgs and unavailable mirrors. Missing evidence must remain explicit.
Public snapshot claims never replace current Safe authorization or execution
outcome checks. Verify actual cache behavior and operation costs separately.
