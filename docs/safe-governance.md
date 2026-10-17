# Guided Safe governance

Settings can prepare one owner addition, replacement, removal or threshold
change. Each action creates a normal zero-value Safe self-CALL, reviewed and
approved through the existing transaction workflow. The requested threshold is
explicit; changing the form never silently rewrites a reviewed proposal.

Preparation reads fresh Safe state. Removal and replacement use the exact
ordered owner list to select the linked-list predecessor, including the head
sentinel. Invalid, duplicate, missing, sentinel and Safe-self owners, the last
owner, invalid thresholds and no-op threshold changes are refused. Removal can
request a resulting threshold appropriate to the remaining owner count.

Guided Review binds the chain, account, version, nonce, ordered owners and
threshold to its original plan. Fresh checks before and after signing and both
execution preparations refuse drift, including a same-nonce owner change. They
preserve the literal proposal for inspection/export. This extra plan applies to
the guided flow; a label or imported description cannot create it. There is no
atomic owner-set guarantee between the last read and inclusion: the Safe still
enforces its actual contract rules.

After a checked matching ExecutionSuccess, an ordinary fresh account read updates
the policy display. Failure to read policy does not erase the verified outcome.
Navigation fences this optional update to its selected account generation, so a
late reply cannot replace another account or a newer reopened account snapshot.

The core tests exercise all eight supported Safe/SafeL2 release fixtures against
contract behavior. `pnpm app:safe-governance` covers guided actions, drift refusals,
readback failure and held-response navigation races; select WebKit with
`SAFU_GOVERNANCE_BROWSER=webkit`. Set `SAFU_GOVERNANCE_SCREENSHOTS` to an absolute
scratch directory.

After building the service and contracts, `pnpm app:safe-governance-worker` uses
an owned Anvil instance, official Safe 1.5, the actual local Worker and built app.
It exports the canonical proposal, exchanges two real development-EOA approval
files, simulates, submits once, checks the receipt/event and reads the resulting
owners, threshold and nonce. Set `SAFU_GOVERNANCE_WORKER_REPORT` to an absolute
path outside the repository. It removes its local processes and temporary state.
The fixture captures each actual simulation response before delivering its
unchanged bytes, status and headers to the browser, without retrying the request.
The final ledger waits up to five seconds, within the overall deadline, for
already-recorded browser API responses to settle. API and wallet counts must
remain unchanged during that wait. RPC work inside those existing requests may
finish under the original RPC budget; failed or aborted requests do not become
successful responses. Controlled delayed balance reads reproduce both the former
premature assertion and the overly strict RPC-completion assertion. A new API
request during settlement remains a failure.
This is local acceptance, separate from protected CI, release, physical-wallet
tests and public transactions. Modules, guards and contract upgrades remain
separate governance milestones.
