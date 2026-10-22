# Website state

The website has four product pages on `safu.biz`: overview, architecture, security,
and roadmap. Main navigation links these pages directly. Technical setup and
contributor instructions live in the repository; personal-site lessons remain in
the research gist.

Content describes the mission, design goals, and major milestones rather than
routine repository changes. Architecture, security, and roadmap have their own
visual diagrams and cards. Public branding is standalone, with no personal project credit.

Safe already supplies account authorization, execution, and onchain hash approval.
Safu’s planned contribution is complete pending proposal data, discoverable approval
records, and independent reconstruction without the hosted transaction service.
Public pending intent is an explicit privacy tradeoff.

The initial separate docs deployment and build splitting have been retired.
Astro builds one `dist/` asset tree for the personal `safu-marketing` Worker.
The separate browser application is available at `app.safu.biz`; the overview
links to its early prototype.

Verification covers all four output routes, their canonical URLs, local links,
assets, anchors, zero client scripts, Astro diagnostics, native quality checks,
and formatting. Desktop/mobile rendering and live production readback remain
separate from local builds and Depot CI.

Passkeys, hosted coordination, device proof, independent recovery, contract audit,
and production Safe transaction execution remain product implementation gates.

The architecture page lists supported Safe 1.3.0, 1.4.0, 1.4.1, and 1.5.0 base/L2
variants with current EOA signing scope. OpenZeppelin is explicitly under evaluation:
no contract or product version is shipped yet. This is compatibility information,
not a repository progress feed.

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
