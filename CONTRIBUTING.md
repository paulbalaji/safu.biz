# Contributing

Use the Node and pnpm versions pinned in `.nvmrc` and `packageManager`.
Follow `README.md` to run the prototype and required checks. Keep changes small,
use Conventional Commits, and include verification evidence in the pull request.

Use the shared core for proposal validation, hashing, and signature encoding.
Run affected behavior and refusal tests. Hashing/encoding changes need an
independent oracle; execution changes need the isolated Anvil demonstration.
Baseline regeneration cannot be used to accept new quality findings.

The website package is static. Add runtime services, client JavaScript, tracking,
or external fetches only for a concrete visitor need. Test the final split output,
not only development routes. Check narrow mobile layouts and keyboard focus.

Keep synthetic examples clearly labeled and planned capabilities separate from
verified behavior. Never commit private handoffs, operational data, wallet keys,
real pending signatures, generated artifacts, credentials, or AI transcripts.

First-party contributions use the repository’s MIT license. Preserve attribution
and license information when adding third-party materials.
