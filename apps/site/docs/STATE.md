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

The account illustration uses a 6px avatar corner. Marketing Worker
`f3ef6a5b-c47a-4f70-b79a-8e265e558a43` serves this presentation change at 100%.
Final live verification matched all nine served files across both origins through
18 GETs, including all four routes, exact stylesheet bytes, MIME and security
headers. The static site still has zero client scripts. Broader rendered/device
behavior remains separately qualified; the root worklist tracks cache-policy
measurement after observing the platform's combined header rules.
