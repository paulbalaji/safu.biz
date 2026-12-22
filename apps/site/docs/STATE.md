# Website state

The public site is a single retirement note at [safu.pbio.xyz](https://safu.pbio.xyz/).
The build checks the canonical URL, local assets, source link, anchors, and absence of client scripts or extra HTML pages.

## Former product site

The following notes describe the previous deployment and its verification.

PR #159 merged the App-aligned typography, restrained palette and simpler review
example. Local Chromium/WebKit rendering passed all four routes at 1280/390 px,
including keyboard focus, 44 px navigation targets, font loading and overflow
checks. These static captures remain separate from hosted interaction/device proof.

PR #160/#163 aligned panels, controls and the account illustration to 4 px corners,
with 3 px chips. The PR #163 release `e757f66` passed all sixteen PR/exact-main
checks and deployed marketing Worker `9cdc6102-c2ac-439d-af70-d5d00e9647ae` at 100%.
Both origins matched its thirteen served files through 26 exact-byte GETs,
including all four routes; the fourteen-file build also contains deployment-only
header metadata. PR #165's App-only release `557df6b` verified those same marketing
bytes again, without another site deployment. The static site still has zero
client scripts. Broader hosted interaction/device behavior and cold/warm asset
cache measurement remain open in the root worklist.

PR #184 simplified the transaction illustration to its recipient, amount and owner
approvals and an “Exact fields and portable approvals” caption. All four pages
passed desktop/narrow capture in Chromium and WebKit, with all sixteen captures
visually reviewed. The source integration and immutable production build retained
identical fourteen-file output. After sixteen PR and sixteen exact-main checks,
Worker `91fdc833-3aed-4fc6-80e0-0a03e2b94a5b` deployed at 100%. Both origins
matched all thirteen served files through 26 exact-byte GETs. The App version,
storage identities and disabled features remained unchanged. Earlier release
records above remain historical; broader device and workflow gates remain open.
