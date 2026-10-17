# Working on the Safu service

- Chain operations are read-only. The service may retain bounded, expiring import
  jobs and parsing evidence, plus verified public publication archives and bounded
  discovery checkpoints. It must never sign, submit chain writes, or acquire
  Safe authority. Reuse `@safu/core` schemas and RPC inspection.
- Production RPC URLs derive only from the Cloudflare `ALCHEMY_API_KEY` secret
  and the supported Alchemy chain metadata. Never expose provider URLs or keys.
- `SAFU_RPC_URLS_JSON` is only for loopback development fixtures. No caller may
  provide a provider URL. There is no external fallback when the secret is absent.
- Preserve body, concurrency, rate, and timeout limits. Cancellation must stop
  avoidable queued RPC work. Errors and logs must not contain provider details.
- Keep the browser assets behind the same origin and security headers. Unknown
  API paths must return JSON rather than the application HTML.
- Use synthetic fixtures and injected clients for refusal tests. Root owns
  shared manifests, lockfiles, Cloudflare configuration, and deployment.
