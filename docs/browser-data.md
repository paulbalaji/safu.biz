# Exporting and importing browser data

Use **Browser data** in Manage Safes, or **Export or import browser data** in
Contacts, to move named Safe bookmarks and Contacts between browsers. Export
requests a JSON download containing only chain IDs, addresses and names. Check
that the file was saved before relying on it.

Selecting a file validates it and shows a preview without writing anything.
Missing entries are added; existing entries are kept. Existing names win by
default. Review the listed conflicts and explicitly choose imported names if you
want those names to replace the current ones. **Apply import** is the only write
action. Imported names are labels, not identity or ownership verification.

If another tab changes the saved data after preview, Apply refuses before either
store is written. Select the file again to review the new result. Unreadable or
unsaved browser data must be resolved through the existing retry/reset controls
before applying an import. Export can still recover valid names held in this tab.

Saved Safes and Contacts use separate browser-storage keys. If one write fails,
the result states which store was saved and which stayed unchanged. A successful
write is not rolled back. Other tabs can race after the final check because browser
storage has no transaction across these two keys. This is a local transfer,
not shared synchronization or a complete backup of Safu.

## Format and limits

The strict format is `safu.browser-data.v1`, with required `safes` and `contacts`
arrays. Each Safe has `chainId`, `safe` and `name`; each Contact has `chainId`,
`address` and `name`. Unknown fields, unsupported versions, invalid addresses,
duplicate identities and invalid names are refused. The selected file and its
actual UTF-8 contents must each fit within 96 KiB.

Existing store limits also apply: 32 Safe bookmarks, 64 Contacts per chain and
128 Contacts total, with respective encoded-store limits of 16,384 and 65,536
bytes. Names retain their existing validation. Import merges entries and never
deletes rows omitted from the file.

The file excludes proposals, approval signatures, transaction history, submission
recovery, wallet sessions, provider settings and API keys. No wallet connection,
RPC request or backend import is needed to preview or apply it.

## Verification

Unit controls cover schema and size refusals, Unicode roundtrips, duplicate
identities, conflict policies, lower store limits, stale previews, independent
write failures and unchanged stores. The browser fixture runs Chromium and WebKit
at 390 and 1280 pixels, including actual peer writes, same-file re-preview and
partial persistence. Run it after building the app:

```sh
SAFU_BROWSER_DATA_REPORT=/tmp/safu-browser-data pnpm exec tsx apps/app/test/browser-data.browser.ts
```

These are local browser-data checks. They establish no Safe authority, wallet
acceptance, transaction outcome or shared-team persistence.
