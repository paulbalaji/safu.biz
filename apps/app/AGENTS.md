# Working on the Safu app

- Use the shared core for proposal parsing, hashing, EIP-712 data, response schemas,
  and signature validation. Show all signed fields before wallet approval.
- Keep Alchemy keys and provider URLs server-side. The browser calls same-origin
  read-only APIs and never accepts or stores a private key.
- Treat wallet identity and Safe state as mutable. Invalidate stale asynchronous
  work before it starts new requests, and discard results after any proposal,
  account, or chain change. Recheck current state before and after signing.
- Rejected, locked, timed-out, or disconnected wallet requests must not trigger a
  different signing method. Keep one wallet request open at a time.
- Use chain metadata for native symbols and decimals. Refuse excess precision;
  never round amounts silently. Preserve advanced imported transaction fields.
- Files remain an independent handoff. Onchain publication requires explicitly
  configured, runtime-checked publishers and a separate wallet transaction.
  Discovery and bucket evidence grant no owner authority; incomplete coverage
  must never be described as no pending work.
- Keep public branding standalone. Reuse the site’s restrained green/off-white
  design, dense transaction review, visible focus, and responsive layouts.
- Test refusal paths and lifecycle races. The local Anvil/browser fixture is not
  a physical-wallet test, public-chain proof, bytecode attestation, or audit.
