# Security

This monorepo contains Safu's transaction core, local CLI, contract fixtures,
marketing website, and documentation. The static website does not connect
wallets or execute transactions. The CLI can sign locally and broadcast when
the operator explicitly runs its execution command.

The project is in early development. No audit, physical-device acceptance,
production transaction execution, or independent recovery proof is claimed.

While the repository is private, report vulnerabilities directly to the
maintainer through an existing private channel. Before public release, enable
and verify GitHub private vulnerability reporting. Do not publish sensitive details,
credentials, or pending production signatures in public issues.

Security-sensitive changes need behavior/refusal tests and review of the exact
final source. The current client supports the documented Safe 1.5.0 EOA path;
it does not attest arbitrary live deployment bytecode. A provider failure, stale
simulation, or indexing response must not create signing authority.
