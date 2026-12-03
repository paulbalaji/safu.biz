# Continuous integration

[The GitHub Actions workflow](../.github/workflows/ci.yml) runs for pull requests,
pushes to `main`, and manual dispatches. It uses standard GitHub-hosted Ubuntu
runners, which are free for public repositories. Workflow permissions are limited
to repository contents read access, and the checkout steps discard credentials.
No hosted Safu service, RPC key, or deployment credential is needed.

## Parallel verification

- `checks` installs the pinned tools and frozen dependencies, audits the lockfile,
  builds every workspace, and runs format, lint, types, unit tests, contract
  oracles, and owned-chain demos. It compares quality changes to the merge base.
- `workspace`, `composition`, and `transactions` aggregate nine browser shards.
  The shards install the pinned Chromium and WebKit builds and use fresh,
  isolated local fixtures.
- `verify` succeeds only after `checks` and all three aggregates succeed. The
  partition guard checks fixture coverage against the merge base and verifies
  that each aggregate refuses missing, skipped, cancelled, and failed results.
- `coordination` runs the browser and Worker end-to-end against isolated Anvil,
  local R2, and local SQLite. It covers publication, discovery, reconstruction,
  and execution.
- `secrets` runs checksum-pinned Gitleaks against the full checkout history. It
  redacts detected values and disregards repository Gitleaks allow directives.

Use `verify`, `coordination`, and `secrets` as the three required GitHub Actions
checks for `main`. To check the partition guard locally, run
`node scripts/check-ci-partitions.mjs origin/main`. See the [root README](../README.md)
for build and test commands. Deployment and public-chain verification are outside
CI.

[GitHub Actions billing and usage](https://docs.github.com/en/actions/concepts/billing-and-usage)
