import assert from "node:assert/strict";
import { unavailableSafeExtensionsFixture } from "./safe-extensions-fixture.js";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, webkit, type Page } from "playwright";
import { parseProposal } from "@safu/core";
import { getAddress, numberToHex } from "viem";
import {
  settleAutomaticAccountReads,
  unsupportedSafeImportFixture,
  unsupportedTokenDiscoveryFixture,
} from "./safe-import-fixture.js";

// Built app, synthetic public data and a controlled request ledger. No external
// provider, wallet permission, signing, source service or transaction submission.
const project = fileURLToPath(new URL("../../..", import.meta.url));
const profile = process.env.SAFU_CONTACTS_PROFILE ?? "full";
assert(
  profile === "full" || profile === "send-visual",
  "Unknown Contacts profile; choose full or send-visual",
);
const output = process.env.SAFU_CONTACTS_REPORT;
if (!output || !isAbsolute(output) || !relative(project, output).startsWith(".."))
  throw new Error("Set SAFU_CONTACTS_REPORT to an absolute scratch directory outside the repo");
await mkdir(output, { recursive: true });
const dist = resolve(project, "apps/app/dist");
const safe = getAddress(numberToHex(100, { size: 20 }));
const owner = getAddress(numberToHex(101, { size: 20 }));
const recipient = getAddress(numberToHex(102, { size: 20 }));
const rawTarget = getAddress(numberToHex(103, { size: 20 }));
const otherChainContact = getAddress(numberToHex(105, { size: 20 }));
const dirtyContact = getAddress(numberToHex(106, { size: 20 }));
const base = `/safes/31337/${safe}`;
const server = createServer(async (request, response) => {
  const pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
  const requested = resolve(dist, pathname === "/" ? "index.html" : `.${pathname}`);
  const file = relative(dist, requested).startsWith("..") ? resolve(dist, "index.html") : requested;
  try {
    const mime: Record<string, string> = {
      ".html": "text/html",
      ".js": "text/javascript",
      ".css": "text/css",
      ".svg": "image/svg+xml",
    };
    const content = await readFile(file);
    response.writeHead(200, { "Content-Type": mime[extname(file)] ?? "application/octet-stream" });
    response.end(content);
  } catch {
    response.writeHead(404).end();
  }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
assert.ok(address && typeof address !== "string");
const origin = `http://127.0.0.1:${address.port}`;
const errors: string[] = [];
const external: string[] = [];
const wallet: unknown[] = [];
const results: unknown[] = [];
let currentContext = "setup";

process.on("uncaughtExceptionMonitor", (error) => {
  const detail = `${currentContext}: ${error.stack ?? error.message}`;
  const message = (
    detail.length <= 4000 ? detail : `${detail.slice(0, 3000)}\n...\n${detail.slice(-995)}`
  )
    .replaceAll("%", "%25")
    .replaceAll("\r", "%0D")
    .replaceAll("\n", "%0A");
  console.error(`::error title=Contacts fixture::${message}`);
});

async function serial<T>(values: readonly T[], action: (value: T) => Promise<void>) {
  await values.reduce<Promise<void>>(async (previous, value) => {
    await previous;
    await action(value);
  }, Promise.resolve());
}

async function checkNoMatchRecovery(
  page: Page,
  calls: readonly { method: string; path: string }[],
  walletRequests: readonly unknown[],
  tabKey: "Tab" | "Alt+Tab",
  screenshotPath?: string,
) {
  const search = page.getByTestId("contacts-search");
  const clearSearch = page.getByTestId("contacts-clear-search");
  const retainedSearch = await search.elementHandle();
  assert.ok(retainedSearch);
  assert.equal(await search.inputValue(), "");
  assert.equal(await clearSearch.count(), 0, "An unfiltered book has no clear action");
  const rows = await page.getByTestId("contact-row").allTextContents();
  assert.ok(rows.length > 0);
  const beforeCalls = [...calls];
  const beforeWallet = [...walletRequests];
  const contactState = () =>
    page.evaluate(() => ({
      contacts: localStorage.getItem("safu.contacts.v1"),
      editorOpen: document.querySelector("[data-testid=contact-editor]")?.hasAttribute("open"),
      name: document.querySelector<HTMLInputElement>("[data-testid=contact-name]")?.value,
      address: document.querySelector<HTMLInputElement>("[data-testid=contact-address]")?.value,
      error: document.querySelector("[data-testid=contact-error]")?.textContent,
      warning: document.querySelector("[data-testid=contacts-storage-warning]")?.textContent,
    }));
  const before = await contactState();
  await search.fill("   ");
  assert.deepEqual(await page.getByTestId("contact-row").allTextContents(), rows);
  assert.equal(await clearSearch.count(), 0, "Whitespace is not a failed search");
  await search.fill("no-local-contact-matches-this-query");
  await clearSearch.waitFor();
  assert.equal(await page.getByTestId("contact-row").count(), 0);
  assert.ok(
    (await page.getByTestId("contacts-empty").innerText()).includes(
      "No contacts match this search.",
    ),
  );
  assert.equal(await clearSearch.count(), 1);
  assert.equal(await clearSearch.getAttribute("type"), "button");
  assert.equal(await clearSearch.isEnabled(), true);
  assert.equal(await clearSearch.evaluate((node) => node.closest("form") === null), true);
  const target = await clearSearch.boundingBox();
  assert.ok(target && target.height >= 44, "Clear search is a native 44px target");
  if (screenshotPath) await page.screenshot({ path: screenshotPath, fullPage: true });
  await search.focus();
  await page.keyboard.press(tabKey);
  assert.equal(await clearSearch.evaluate((node) => node === document.activeElement), true);
  assert.equal(await clearSearch.evaluate((node) => node.matches(":focus-visible")), true);
  await page.keyboard.press("Enter");
  assert.equal(await search.inputValue(), "");
  assert.equal(await clearSearch.count(), 0);
  assert.deepEqual(await page.getByTestId("contact-row").allTextContents(), rows);
  assert.equal(
    await retainedSearch.evaluate(
      (node) =>
        node === document.querySelector("[data-testid=contacts-search]") &&
        node === document.activeElement,
    ),
    true,
    "Clear restores the same mounted search input and its focus",
  );
  assert.deepEqual(
    await contactState(),
    before,
    "Search recovery preserves contact bytes, draft, editor, errors and warnings",
  );
  assert.deepEqual(calls, beforeCalls, "Search recovery performs no API work");
  assert.deepEqual(walletRequests, beforeWallet, "Search recovery performs no wallet work");
}

async function checkContactSendEntry(
  page: Page,
  calls: readonly { method: string; path: string }[],
  walletRequests: readonly unknown[],
  visual?: {
    prefilledPath: string;
    cancelPath: string;
    captured: { state: string; path: string }[];
  },
) {
  const row = page.getByTestId("contact-row").filter({ hasText: recipient });
  const send = row.getByTestId("send-to-contact");
  assert.equal(await send.count(), 1);
  assert.equal(await send.getAttribute("type"), "button");
  assert.equal(await send.isEnabled(), true);
  const bounds = await send.boundingBox();
  assert(bounds && bounds.height >= 44 && bounds.width >= 44);
  const beforeCalls = [...calls],
    beforeWallet = [...walletRequests];
  const stored = await page.evaluate(() => localStorage.getItem("safu.contacts.v1"));
  assert(stored);
  const contactsUrl = page.url();
  const contactName = (await row.locator(".contact-name").innerText()).trim();
  assert(contactName);
  const replaceContacts = (remove: boolean) =>
    page.evaluate(
      ({ value, address: recipientAddress, removeContact }) => {
        const saved: unknown = JSON.parse(value);
        if (
          typeof saved !== "object" ||
          saved === null ||
          !Array.isArray(Reflect.get(saved, "contacts"))
        )
          throw new Error("Missing controlled contact fixture");
        const entries: unknown[] = Reflect.get(saved, "contacts");
        localStorage.setItem(
          "safu.contacts.v1",
          removeContact
            ? JSON.stringify({
                schemaVersion: "safu.contacts.v1",
                contacts: entries.filter(
                  (entry) =>
                    typeof entry !== "object" ||
                    entry === null ||
                    Reflect.get(entry, "address") !== recipientAddress,
                ),
              })
            : value,
        );
      },
      { value: stored, address: recipient, removeContact: remove },
    );
  // Actual stale attached native button: URL changes without a React route commit.
  // It must refuse each old closure instead of selecting another account/network.
  await serial(
    [`/safes/1/${safe}/contacts`, `/safes/31337/${rawTarget}/contacts`, "/"],
    async (staleRoute) => {
      await page.evaluate((path) => history.replaceState(history.state, "", path), staleRoute);
      await send.click();
      await page
        .getByTestId("contact-error")
        .filter({ hasText: "current Safe and network" })
        .waitFor();
      assert.equal(await page.getByTestId("send-view").count(), 0);
      await page.evaluate((url) => history.replaceState(history.state, "", url), contactsUrl);
    },
  );
  await replaceContacts(true);
  await send.click();
  await page.getByTestId("contact-error").filter({ hasText: "saved contact changed" }).waitFor();
  assert.equal(await page.getByTestId("send-view").count(), 0);
  await replaceContacts(false);
  // Retain a real invalid duplicate-add error, search and editor draft through Cancel.
  const editor = page.getByTestId("contact-editor");
  if ((await editor.getAttribute("open")) === null)
    await editor.locator(":scope > summary").click();
  await page.getByTestId("contact-name").fill("Unsubmitted contact draft");
  await page.getByTestId("contact-address").fill(recipient);
  await page.getByTestId("save-contact").click();
  const snapshot = () =>
    page.evaluate(() => ({
      query: document.querySelector<HTMLInputElement>("[data-testid=contacts-search]")?.value,
      name: document.querySelector<HTMLInputElement>("[data-testid=contact-name]")?.value,
      address: document.querySelector<HTMLInputElement>("[data-testid=contact-address]")?.value,
      error: document.querySelector("[data-testid=contact-error]")?.textContent,
      editorOpen: document.querySelector("[data-testid=contact-editor]")?.hasAttribute("open"),
      stored: localStorage.getItem("safu.contacts.v1"),
    }));
  const retained = await snapshot();
  assert(retained.error?.includes("already saved"));
  assert.equal(retained.query, "recipient");
  assert.equal(retained.editorOpen, true);
  await send.focus();
  await page.keyboard.press("Enter");
  await page.getByTestId("send-view").waitFor();
  assert.equal(new URL(page.url()).pathname, `${base}/send`);
  assert.equal(await page.getByTestId("transaction-to").inputValue(), recipient);
  assert.equal(await page.getByTestId("transaction-value").inputValue(), "");
  assert.equal(await page.getByTestId("transaction-data").inputValue(), "0x");
  assert.equal(await page.getByTestId("compose-proposal").isDisabled(), true);
  assert.equal(
    await page.getByTestId("contact-send-label").innerText(),
    `${contactName} · Saved contact`,
  );
  assert.deepEqual(calls, beforeCalls, "Contacts entry performs no API work");
  assert.deepEqual(walletRequests, beforeWallet);
  if (visual) {
    await page.screenshot({ path: visual.prefilledPath, fullPage: true });
    visual.captured.push({ state: "contact-send-prefilled", path: visual.prefilledPath });
  }
  await page.getByTestId("cancel-transaction").click();
  await page.getByTestId("contacts-page").waitFor();
  assert.equal(new URL(page.url()).pathname, `${base}/contacts`);
  assert.deepEqual(
    await snapshot(),
    retained,
    "Cancel preserves search/form/error/storage exactly",
  );
  await page.waitForFunction((target) => {
    const active = document.activeElement;
    return (
      active instanceof HTMLButtonElement &&
      active.dataset.testid === "send-to-contact" &&
      active.closest("li")?.textContent?.includes(target)
    );
  }, recipient);
  if (visual) {
    await page.screenshot({ path: visual.cancelPath, fullPage: true });
    visual.captured.push({ state: "contacts-cancel-restored", path: visual.cancelPath });
  }
  // Removal after opening is refused at actual Review before its ordinary API wave.
  await send.click();
  await page.getByTestId("transaction-value").fill("0.1");
  const sendUrl = page.url();
  await serial([`/safes/1/${safe}/send`, `/safes/31337/${rawTarget}/send`], async (staleRoute) => {
    await page.evaluate((path) => history.replaceState(history.state, "", path), staleRoute);
    await page.getByTestId("compose-proposal").click();
    await page
      .getByTestId("send-review-error")
      .filter({ hasText: "contact or Safe context changed" })
      .waitFor();
    assert.equal(await page.getByTestId("transaction-review").count(), 0);
    assert.deepEqual(calls, beforeCalls, "Changed network/Safe Review refuses locally");
    await page.evaluate((url) => history.replaceState(history.state, "", url), sendUrl);
  });
  await replaceContacts(true);
  await page.getByTestId("compose-proposal").click();
  await page
    .getByTestId("send-review-error")
    .filter({ hasText: "contact or Safe context changed" })
    .waitFor();
  assert.equal(await page.getByTestId("transaction-review").count(), 0);
  assert.equal(await page.getByTestId("transaction-value").inputValue(), "0.1");
  assert.deepEqual(calls, beforeCalls, "Removed-contact Review refuses before Safe/inspect work");
  await replaceContacts(false);
  await page.getByTestId("cancel-transaction").click();
  await page.getByTestId("contacts-page").waitFor();
  assert.deepEqual(await snapshot(), retained);
  assert.deepEqual(walletRequests, beforeWallet);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
}

async function checkMatchedReviewIdentity(
  page: Page,
  calls: readonly { method: string; path: string }[],
  walletRequests: readonly unknown[],
  tabKey: "Tab" | "Alt+Tab",
) {
  const details = page.getByTestId("review-matched-safe-details");
  await details.waitFor();
  assert.equal(await details.count(), 1);
  assert.equal(await page.getByTestId("review-account-summary").count(), 0);
  assert.equal(await details.getAttribute("open"), null);
  const header = page.getByTestId("safe-context");
  assert.equal(await header.isVisible(), true);
  const visibleName = header.locator("h2").getByText("Contacts fixture", { exact: true });
  assert.equal(await visibleName.filter({ visible: true }).count(), 1);
  const network = header.locator(".safe-context-chain");
  assert.equal(await network.isVisible(), true);
  assert.match(await network.innerText(), /Local fixture/);
  const copy = header.getByRole("button", { name: /^Copy Safe address / });
  assert.equal(await copy.count(), 1);
  assert.equal(await copy.isVisible(), true);
  assert.equal(await copy.getAttribute("title"), safe);
  assert.ok((await copy.getAttribute("aria-label"))?.endsWith(`Full address ${safe}`));
  const before = {
    calls: [...calls],
    wallet: [...walletRequests],
    url: page.url(),
    hash: (await page.getByTestId("proposal-hash").innerText()).trim(),
    storage: await page.evaluate(() => ({
      local: Object.entries(localStorage).sort(),
      session: Object.entries(sessionStorage).sort(),
    })),
  };
  assert.match(before.hash, /^0x[0-9a-fA-F]{64}$/);
  const summary = details.locator(":scope > summary");
  await page.getByRole("heading", { name: "Review transaction", exact: true }).focus();
  await page.keyboard.press(tabKey);
  assert.equal(await summary.evaluate((node) => node === document.activeElement), true);
  assert.equal(await summary.evaluate((node) => node.matches(":focus-visible")), true);
  const target = await summary.boundingBox();
  assert.ok(target && target.height >= 44, "Safe details is a native 44px target");
  await page.keyboard.press("Enter");
  assert.equal(await details.getAttribute("open"), "");
  assert.equal(await page.getByTestId("review-matched-safe-name").innerText(), "Contacts fixture");
  assert.equal(await page.getByTestId("review-matched-safe-chain").innerText(), "Local fixture");
  assert.equal(await page.getByTestId("review-safe-address-exact").innerText(), safe);
  assert.equal(await page.getByTestId("review-safe-address-exact").isVisible(), true);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.keyboard.press("Enter");
  assert.equal(await details.getAttribute("open"), null);
  assert.equal(await summary.evaluate((node) => node === document.activeElement), true);
  assert.deepEqual(calls, before.calls, "Safe details adds no API work");
  assert.deepEqual(walletRequests, before.wallet, "Safe details adds no wallet work");
  assert.equal(page.url(), before.url);
  assert.equal((await page.getByTestId("proposal-hash").innerText()).trim(), before.hash);
  assert.deepEqual(
    await page.evaluate(() => ({
      local: Object.entries(localStorage).sort(),
      session: Object.entries(sessionStorage).sort(),
    })),
    before.storage,
    "Native Safe disclosure preserves stored state",
  );
}

async function chooseContact(page: Page, button: string) {
  await page.getByTestId(button).first().click();
  await page.getByTestId("contact-picker").waitFor();
  await page.getByTestId("contact-picker-search").fill("Recipient");
  const option = page.getByTestId("contact-picker-option").filter({ hasText: recipient });
  await option.click();
}

try {
  await serial([chromium, webkit], async (engine) => {
    currentContext = engine.name();
    const contactTabKey =
      engine.name() === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab";
    const browser = await engine.launch();
    try {
      await serial([1280, 390, 320], async (width) => {
        currentContext = `${engine.name()}-${width}`;
        const context = await browser.newContext({ viewport: { width, height: 900 } });
        const calls: { method: string; path: string }[] = [];
        const captured: { state: string; path: string }[] = [];
        let disabledPickerLookupRequests = 0;
        let knownContactsBrowseCount = 0;
        let contactAbiHold: { notifyEntered(): void; released: Promise<void> } | undefined;
        // One-use fixture hold, armed only for the explicit contact Review race.
        let contactSafeRefreshHold:
          | { notifyEntered: () => void; released: Promise<void> }
          | undefined;
        const holdNextContactSafeRefresh = () => {
          assert.equal(contactSafeRefreshHold, undefined);
          const callbacks: { entered?: () => void; released?: () => void } = {};
          let timer: ReturnType<typeof setTimeout> | undefined;
          const entered = new Promise<void>((resolveEntry, rejectEntry) => {
            callbacks.entered = resolveEntry;
            // Same12s per-action bound as page.setDefaultTimeout below; no added sleep.
            timer = setTimeout(
              () => rejectEntry(new Error("Contact Review did not enter its Safe refresh")),
              12_000,
            );
          });
          const released = new Promise<void>((resolveResponse) => {
            callbacks.released = resolveResponse;
          });
          assert(callbacks.entered && callbacks.released);
          const notify = callbacks.entered,
            releaseResponse = callbacks.released;
          const hold = {
            notifyEntered: () => {
              if (timer !== undefined) clearTimeout(timer);
              notify();
            },
            released,
          };
          contactSafeRefreshHold = hold;
          return {
            entered,
            release: releaseResponse,
            dispose: () => {
              if (timer !== undefined) clearTimeout(timer);
              releaseResponse();
              if (contactSafeRefreshHold === hold) contactSafeRefreshHold = undefined;
            },
          };
        };
        try {
          await context.exposeFunction("contactsFixtureWallet", (input: unknown) =>
            wallet.push(input),
          );
          await context.addInitScript(
            ({ safe: seededSafe, owner: seededOwner }) => {
              localStorage.setItem(
                "safu.saved-safes.v1",
                JSON.stringify({
                  schemaVersion: "safu.saved-safes.v1",
                  safes: [{ chainId: 31337, safe: seededSafe, name: "Contacts fixture" }],
                }),
              );
              localStorage.setItem(
                "safu.contacts.v1",
                JSON.stringify({
                  schemaVersion: "safu.contacts.v1",
                  contacts: [{ chainId: 31337, address: seededOwner, name: "Operations owner" }],
                }),
              );
              Reflect.set(window, "ethereum", {
                on() {},
                removeListener() {},
                async request(input: unknown) {
                  const bridge: unknown = Reflect.get(window, "contactsFixtureWallet");
                  if (typeof bridge === "function") await bridge(input);
                  throw new Error("Contacts acceptance must never request wallet permission");
                },
              });
            },
            { safe, owner },
          );
          await context.route("**/*", async (route) => {
            const request = route.request();
            const url = new URL(request.url());
            if (url.origin !== origin) {
              external.push(url.href);
              return route.abort();
            }
            if (!url.pathname.startsWith("/api/")) return route.continue();
            calls.push({ method: request.method(), path: url.pathname });
            assert.ok(calls.length <= 30, "Contacts acceptance has a finite request budget");
            if (url.pathname === "/api/safe-extensions") {
              assert.equal(route.request().method(), "GET", "Extension observations are reads");
              return route.fulfill({ json: unavailableSafeExtensionsFixture(url) });
            }
            if (url.pathname === "/api/chains")
              return route.fulfill({
                json: {
                  chains: [
                    {
                      chainId: 31337,
                      name: "Local fixture",
                      nativeCurrencySymbol: "ETH",
                      nativeCurrencyDecimals: 18,
                    },
                  ],
                },
              });
            const state = {
              chainId: 31337,
              safe,
              version: "1.5.0",
              blockNumber: "123",
              nonce: "7",
              owners: [owner],
              threshold: 1,
            };
            if (url.pathname === "/api/safe") {
              const hold = contactSafeRefreshHold;
              if (hold) {
                contactSafeRefreshHold = undefined;
                assert.equal(request.method(), "GET");
                assert.equal(url.searchParams.get("chainId"), "31337");
                assert.equal(url.searchParams.get("address"), safe);
                assert.equal(request.postData(), null);
                hold.notifyEntered();
                await hold.released;
              }
              return route.fulfill({ json: state });
            }
            if (url.pathname === "/api/balance")
              return route.fulfill({
                json: { chainId: 31337, safe, blockNumber: "123", balance: "1000000000000000000" },
              });
            if (url.pathname === "/api/safe-import")
              return route.fulfill({ json: unsupportedSafeImportFixture(url) });
            if (url.pathname === "/api/token-discovery")
              return route.fulfill({ status: 400, json: unsupportedTokenDiscoveryFixture(url) });
            if (url.pathname === "/api/contract-abi") {
              const hold = contactAbiHold;
              if (hold) {
                contactAbiHold = undefined;
                assert.equal(request.method(), "GET");
                assert.equal(url.searchParams.get("chainId"), "31337");
                assert.equal(url.searchParams.get("address"), rawTarget);
                hold.notifyEntered();
                await hold.released;
              }
              return route.fulfill({
                status: 404,
                json: { error: { code: "source_not_found", message: "No fixture source." } },
              });
            }
            if (url.pathname === "/api/proposal/inspect") {
              const proposal = parseProposal(request.postDataJSON());
              assert.equal(proposal.chainId, 31337);
              assert.equal(proposal.safe, safe);
              assert.equal(proposal.transaction.to, recipient);
              assert.equal(proposal.transaction.value, "100000000000000000");
              assert.equal(proposal.transaction.data, "0x");
              assert.equal(proposal.transaction.nonce, "7");
              return route.fulfill({
                json: { ...state, contractHash: proposal.safeTxHash, nonceMatches: true },
              });
            }
            return route.fulfill({
              status: 400,
              json: { error: { code: "fixture_unavailable", message: "Controlled fixture." } },
            });
          });

          const page = await context.newPage();
          page.setDefaultTimeout(12_000);
          page.on("pageerror", (error) =>
            errors.push(`${engine.name()}/${width}: ${error.message}`),
          );
          await page.goto(origin);
          assert.equal(
            await page.getByTestId("send-to-contact").count(),
            0,
            "No Contacts Send without a loaded Safe",
          );
          await page.locator(`[data-testid=saved-safe-card][data-safe-address='${safe}']`).click();
          await settleAutomaticAccountReads(page);
          await page.getByTestId("native-balance").filter({ hasText: "1" }).waitFor();

          const beforeContacts = calls.length;
          await page.getByTestId("account-contacts-nav").click();
          await page.getByTestId("contacts-page").waitFor();
          assert.equal(new URL(page.url()).pathname, `${base}/contacts`);
          assert.equal(calls.length, beforeContacts, "Opening Contacts performs no API work");
          const editor = page.getByTestId("contact-editor");
          const editorSummary = editor.locator(":scope > summary");
          const nameField = page.getByTestId("contact-name");
          const originalNameField = await nameField.elementHandle();
          assert.ok(originalNameField);
          assert.equal(await editor.getAttribute("open"), null);
          assert.equal(await editorSummary.innerText(), "Add contact");
          assert.equal(await nameField.isVisible(), false);
          assert.equal(await page.getByTestId("contact-row").count(), 1);
          const editorSummaryBounds = await editorSummary.boundingBox();
          assert.ok(editorSummaryBounds && editorSummaryBounds.height >= 44);
          const storedBeforeDraft = await page.evaluate(() =>
            localStorage.getItem("safu.contacts.v1"),
          );
          await editorSummary.focus();
          await page.keyboard.press("Enter");
          await nameField.fill("Retained local draft");
          await page.getByTestId("contact-address").fill(recipient);
          await editorSummary.focus();
          await page.keyboard.press("Enter");
          assert.equal(await nameField.isVisible(), false);
          assert.equal(await nameField.inputValue(), "Retained local draft");
          assert.equal(await page.getByTestId("contact-address").inputValue(), recipient);
          assert.equal(
            await page.evaluate(() => localStorage.getItem("safu.contacts.v1")),
            storedBeforeDraft,
          );
          await editorSummary.focus();
          await page.keyboard.press("Enter");
          assert.equal(
            await originalNameField.evaluate(
              (node) => node === document.querySelector("[data-testid=contact-name]"),
            ),
            true,
          );
          assert.equal(
            calls.length,
            beforeContacts,
            "Contact disclosure preserves draft and storage with no API work",
          );
          await page.waitForFunction(
            () =>
              document
                .querySelector("[data-testid=activity-import-progress]")
                ?.classList.contains("activity-import-complete") === true &&
              !document.querySelector(
                "[data-testid=cancel-activity-import],[data-testid=continue-activity-import]",
              ),
          );
          const completion = page.getByTestId("activity-import-progress");
          assert.equal(await completion.getAttribute("role"), "status");
          assert.equal(
            (await completion.locator("p").textContent())?.trim(),
            "Transaction import checks finished. Each category shows what was available.",
          );
          assert.equal(
            await completion.evaluate(
              (node) =>
                node.classList.contains("activity-import-complete") &&
                node.getBoundingClientRect().width <= 1 &&
                node.getBoundingClientRect().height <= 1,
            ),
            true,
          );

          await checkNoMatchRecovery(
            page,
            calls,
            wallet,
            contactTabKey,
            profile === "full"
              ? resolve(output, `${engine.name()}-${width}-no-match.png`)
              : undefined,
          );
          if (profile === "full")
            captured.push({
              state: "contacts-no-match",
              path: resolve(output, `${engine.name()}-${width}-no-match.png`),
            });

          const browserData = page.locator(".browser-data-entry");
          const browserDataSummary = browserData.locator(":scope > summary");
          await browserDataSummary.focus();
          await page.keyboard.press("Enter");
          const importDetails = browserData.getByTestId("browser-data-import");
          const importSummary = importDetails.locator(":scope > summary");
          const importInput = browserData.getByTestId("browser-data-file");
          const retainedImportInput = await importInput.elementHandle();
          assert.ok(retainedImportInput);
          assert.equal(await importDetails.getAttribute("open"), null);
          assert.equal(await importInput.isVisible(), false);
          assert.equal(
            await browserData.getByRole("button", { name: "Export JSON" }).isVisible(),
            true,
          );
          const beforeBrowserDataStorage = await page.evaluate(() => ({
            safes: localStorage.getItem("safu.saved-safes.v1"),
            contacts: localStorage.getItem("safu.contacts.v1"),
          }));
          const measureImportSummary = () =>
            importSummary.evaluate((summary) => {
              const bounds = summary.getBoundingClientRect();
              const panel = summary.closest(".browser-data-transfer");
              if (!panel) throw new Error("Browser-data panel is missing");
              const parent = panel.getBoundingClientRect();
              const style = getComputedStyle(summary);
              return {
                x: bounds.x - parent.x,
                y: bounds.y - parent.y,
                width: bounds.width,
                height: bounds.height,
                background: style.backgroundColor,
                outlineWidth: style.outlineWidth,
                outlineOffset: style.outlineOffset,
                outlineStyle: style.outlineStyle,
                outlineColor: style.outlineColor,
                focused: summary === document.activeElement,
                focusVisible: summary.matches(":focus-visible"),
              };
            });
          const importClosed = await measureImportSummary();
          assert.ok(importClosed.height >= 44);
          await importSummary.hover();
          const importHovered = await measureImportSummary();
          assert.equal(importHovered.background, importClosed.background);
          assert.equal(importHovered.outlineWidth, "1px");
          assert.equal(importHovered.outlineStyle, "solid");
          assert.equal(importHovered.outlineOffset, "-1px");
          assert.notEqual(importHovered.outlineColor, "rgba(0, 0, 0, 0)");
          await browserData.getByRole("button", { name: "Export JSON" }).focus();
          await page.keyboard.press(
            engine.name() === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab",
          );
          const importFocused = await measureImportSummary();
          assert.equal(importFocused.focused, true);
          assert.equal(importFocused.focusVisible, true);
          assert.equal(importFocused.outlineWidth, "2px");
          assert.equal(importFocused.outlineOffset, "2px");
          if (profile === "full") {
            await page.screenshot({
              path: resolve(output, `${engine.name()}-${width}-browser-data.png`),
              fullPage: true,
            });
            captured.push({
              state: "browser-data",
              path: resolve(output, `${engine.name()}-${width}-browser-data.png`),
            });
          }
          await page.keyboard.press("Enter");
          await importInput.waitFor();
          const importOpened = await measureImportSummary();
          await page.keyboard.press("Enter");
          const importReclosed = await measureImportSummary();
          assert.equal(await importDetails.getAttribute("open"), null);
          assert.equal(await importInput.isVisible(), false);
          for (const focusedState of [importFocused, importOpened, importReclosed]) {
            assert.equal(focusedState.focused, true);
            assert.equal(focusedState.focusVisible, true);
            assert.equal(focusedState.outlineWidth, "2px");
            assert.equal(focusedState.outlineStyle, "solid");
            assert.equal(focusedState.outlineOffset, "2px");
            assert.equal(focusedState.background, importClosed.background);
          }
          for (const measured of [importHovered, importFocused, importOpened, importReclosed]) {
            for (const key of ["x", "y", "width", "height"] as const) {
              assert.ok(Math.abs(measured[key] - importClosed[key]) <= 0.5);
            }
          }
          await page.keyboard.press("Enter");
          await importInput.waitFor();
          assert.equal(
            await retainedImportInput.evaluate(
              (node) => node === document.querySelector("[data-testid=browser-data-file]"),
            ),
            true,
          );
          assert.deepEqual(
            await page.evaluate(() => ({
              safes: localStorage.getItem("safu.saved-safes.v1"),
              contacts: localStorage.getItem("safu.contacts.v1"),
            })),
            beforeBrowserDataStorage,
          );
          const browserDataControls = await browserData.evaluate((element) => {
            const input = element.querySelector<HTMLInputElement>('input[type="file"]');
            const button = element.querySelector<HTMLButtonElement>("button");
            if (!input || !button) throw new Error("Browser-data controls are missing");
            const bounds = element.getBoundingClientRect();
            const file = input.getBoundingClientRect();
            const exportButton = button.getBoundingClientRect();
            return {
              fileHeight: file.height,
              fileButtonMinHeight: getComputedStyle(input, "::file-selector-button").minHeight,
              exportHeight: exportButton.height,
              controlsFit:
                file.left >= bounds.left &&
                file.right <= bounds.right + 1 &&
                exportButton.left >= bounds.left &&
                exportButton.right <= bounds.right + 1,
              fileInputVisible: getComputedStyle(input).display !== "none" && file.width > 0,
              pageFits: document.documentElement.scrollWidth <= innerWidth,
            };
          });
          assert.ok(browserDataControls.fileHeight >= 44, "Native file input is a 44px target");
          assert.ok(
            Number.parseFloat(browserDataControls.fileButtonMinHeight) >= 44,
            "Native Choose file button preserves a 44px target",
          );
          assert.ok(browserDataControls.exportHeight >= 44, "Export has a 44px target");
          assert.ok(browserDataControls.controlsFit && browserDataControls.pageFits);
          assert.equal(browserDataControls.fileInputVisible, true);
          await browserDataSummary.click();
          assert.equal(calls.length, beforeContacts, "Browser-data disclosure adds no API work");
          await page.getByTestId("contact-name").fill("Recipient treasury");
          await page.getByTestId("contact-address").fill(recipient);
          await page.getByTestId("save-contact").click();
          await page.getByTestId("contacts-search").fill("recipient");
          assert.equal(await page.getByTestId("contacts-clear-search").count(), 0);
          const addedRecipient = page.getByTestId("contact-row").filter({ hasText: recipient });
          await addedRecipient.waitFor();
          await addedRecipient.getByTestId("edit-contact").click();
          assert.notEqual(await editor.getAttribute("open"), null);
          assert.equal(await nameField.inputValue(), "Recipient treasury");
          await nameField.fill("Recipient treasury updated");
          await page.getByTestId("save-contact").click();
          await addedRecipient.getByText("Recipient treasury updated", { exact: true }).waitFor();
          assert.equal(await nameField.inputValue(), "");
          assert.equal(await page.getByTestId("cancel-contact-edit").count(), 0);
          assert.notEqual(
            await editor.getAttribute("open"),
            null,
            "Successful edits retain the existing rapid-add form",
          );
          await page.getByTestId("contacts-search").fill("");
          await page.getByTestId("contact-name").fill("Remove me");
          await page.getByTestId("contact-address").fill(rawTarget);
          await page.getByTestId("save-contact").click();
          const removable = page.getByTestId("contact-row").filter({ hasText: rawTarget });
          const removeButton = removable.getByTestId("remove-contact");
          await removeButton.focus();
          await removeButton.click();
          await removable.waitFor({ state: "detached" });
          await page.waitForFunction(
            () => document.querySelector("[data-testid=contact-name]") === document.activeElement,
          );
          assert.equal(
            await page
              .getByTestId("contact-name")
              .evaluate((element) => element === document.activeElement),
            true,
            "Deleting the focused row restores focus to the add-contact name field",
          );
          await nameField.fill("Remove while closed");
          await page.getByTestId("contact-address").fill(rawTarget);
          await page.getByTestId("save-contact").click();
          await editorSummary.focus();
          await page.keyboard.press("Enter");
          await removable.getByTestId("remove-contact").click();
          await removable.waitFor({ state: "detached" });
          await page.waitForFunction(
            () =>
              document.querySelector("[data-testid=contact-editor] > summary") ===
              document.activeElement,
          );
          assert.equal(await editor.getAttribute("open"), null);
          assert.equal(await nameField.isVisible(), false);

          await page.getByTestId("contacts-search").fill("recipient");
          assert.equal(calls.length, beforeContacts, "Contact CRUD and search perform no API work");
          await checkContactSendEntry(
            page,
            calls,
            wallet,
            profile === "send-visual"
              ? {
                  prefilledPath: resolve(
                    output,
                    `${engine.name()}-${width}-contact-send-prefilled.png`,
                  ),
                  cancelPath: resolve(
                    output,
                    `${engine.name()}-${width}-contacts-cancel-restored.png`,
                  ),
                  captured,
                }
              : undefined,
          );

          await page.getByTestId("account-settings-nav").click();
          const ownerIdentity = page.getByTestId("owner-address");
          await ownerIdentity.getByText("Operations owner", { exact: true }).waitFor();
          assert.ok((await ownerIdentity.textContent())?.includes(owner));
          await page
            .getByTestId("settings-extensions")
            .getByText(/Extension observations are unavailable/)
            .waitFor();
          assert.equal(calls.filter((call) => call.path === "/api/safe-extensions").length, 1);
          assert.equal(
            calls.length,
            beforeContacts + 1,
            "Owner labels add no work beyond the single Settings observation",
          );

          await page.getByTestId("new-transaction").click();
          await page.getByTestId("interact-with-contract").click();
          const contractPicker = page.getByTestId("choose-contract-contact");
          await contractPicker.focus();
          await contractPicker.click();
          assert.equal(
            await page
              .getByTestId("contact-picker-search")
              .evaluate((element) => element === document.activeElement),
            true,
            "Opening the contact picker focuses local search",
          );
          await page.keyboard.press("Escape");
          await page.getByTestId("contact-picker").waitFor({ state: "detached" });
          await page.waitForFunction(
            () =>
              document.querySelector("[data-testid=choose-contract-contact]") ===
              document.activeElement,
          );
          assert.equal(
            await contractPicker.evaluate((element) => element === document.activeElement),
            true,
            "Escape restores the contact-picker trigger",
          );
          await contractPicker.click();
          const pickerBounds = await page.getByTestId("contact-picker").boundingBox();
          assert.ok(pickerBounds && (pickerBounds.x > 2 || pickerBounds.y > 2));
          assert.ok(
            pickerBounds &&
              pickerBounds.x >= 0 &&
              pickerBounds.y >= 0 &&
              pickerBounds.x + pickerBounds.width <= width + 1 &&
              pickerBounds.y + pickerBounds.height <= 901,
            "The open chooser fits the viewport at every supported width",
          );
          if (profile === "full") {
            const path = resolve(output, `${engine.name()}-${width}-contact-picker-open.png`);
            await page.screenshot({ path, fullPage: false });
            captured.push({ state: "contact-picker-open", path });
          }
          await page.mouse.click(2, 2);
          await page.getByTestId("contact-picker").waitFor({ state: "detached" });
          await page.waitForFunction(
            () =>
              document.querySelector("[data-testid=choose-contract-contact]") ===
              document.activeElement,
          );
          assert.equal(
            await contractPicker.evaluate((element) => element === document.activeElement),
            true,
            "Backdrop dismissal restores the contact-picker trigger",
          );
          // Actual reachable parent transition: a valid target's ORIGINAL400ms
          // automatic lookup starts while contacts are open. The installed clock is
          // paused for that debounce, then resumed for the rest of this context.
          // No disabled prop/DOM mutation supplies the proof.
          const abiCallbacks: { entered?: () => void; release?: () => void } = {};
          let abiTimer: ReturnType<typeof setTimeout> | undefined;
          const abiEntered = new Promise<void>((done, fail) => {
            abiCallbacks.entered = () => {
              if (abiTimer) clearTimeout(abiTimer);
              done();
            };
            abiTimer = setTimeout(
              () => fail(new Error("Automatic ABI lookup did not start")),
              12_000,
            );
          });
          // Retain rejection until awaited without an unhandled Node rejection
          // if an earlier browser action fails and finally releases the hold.
          void abiEntered.catch(() => undefined);
          const abiReleased = new Promise<void>((done) => {
            abiCallbacks.release = done;
          });
          assert(abiCallbacks.entered && abiCallbacks.release);
          const releaseAbi = abiCallbacks.release;
          const beforeDisabledPicker = calls.length;
          let clockPaused = false;
          contactAbiHold = { notifyEntered: abiCallbacks.entered, released: abiReleased };
          try {
            await page.clock.install({ time: new Date() });
            await page.clock.pauseAt(new Date(Date.now() + 1000));
            clockPaused = true;
            await page.getByTestId("contract-target").fill(rawTarget);
            await contractPicker.click();
            await page.getByTestId("contact-picker").waitFor();
            assert.equal(await contractPicker.isDisabled(), false);
            await page.clock.runFor(400);
            await abiEntered;
            await page.getByTestId("contact-picker").waitFor({ state: "detached" });
            assert.equal(await contractPicker.isDisabled(), true);
            assert.equal(
              await contractPicker.evaluate((node) => document.activeElement === node),
              false,
            );
            assert.equal(await page.getByTestId("contract-target").inputValue(), rawTarget);
            assert.deepEqual(calls.slice(beforeDisabledPicker), [
              { method: "GET", path: "/api/contract-abi" },
            ]);
            disabledPickerLookupRequests = 1;
            await page.clock.resume();
            clockPaused = false;
            releaseAbi();
            await page.getByTestId("contract-error").waitFor();
            await page.waitForFunction(
              () =>
                document.querySelector<HTMLButtonElement>("[data-testid=choose-contract-contact]")
                  ?.disabled === false,
            );
            assert.equal(
              await page.getByTestId("contact-picker").count(),
              0,
              "Settling the parent does not reopen contacts",
            );
            await contractPicker.click();
            assert.equal(
              await page
                .getByTestId("contact-picker-search")
                .evaluate((node) => document.activeElement === node),
              true,
            );
            await page.keyboard.press("Escape");
            await page.getByTestId("contact-picker").waitFor({ state: "detached" });
          } finally {
            if (abiTimer) clearTimeout(abiTimer);
            releaseAbi();
            contactAbiHold = undefined;
            if (clockPaused) await page.clock.resume();
          }
          await contractPicker.click();
          await page.getByTestId("contact-picker-search").fill("Recipient");
          await page.getByTestId("contact-picker-option").filter({ hasText: recipient }).click();
          assert.equal(await page.getByTestId("contract-target").inputValue(), recipient);
          await page.getByTestId("contract-back").click();

          await page.getByTestId("new-transaction").click();
          await page.getByTestId("create-native-batch").click();
          await chooseContact(page, "choose-native-payment-contact");
          assert.equal(
            await page.getByTestId("native-payment-recipient").first().inputValue(),
            recipient,
          );
          await page.getByTestId("batch-action-type").first().selectOption("raw");
          await page.getByTestId("choose-batch-target-contact").click();
          await page.getByTestId("contact-picker-search").fill("Recipient");
          await page.getByTestId("contact-picker-option").filter({ hasText: recipient }).click();
          assert.equal(await page.getByTestId("batch-raw-target").inputValue(), recipient);
          await page.getByTestId("batch-action-type").nth(1).selectOption("token");
          const beforeTokenTargetSelection = calls.length;
          const tokenMetadata = page.waitForResponse(
            (response) => new URL(response.url()).pathname === "/api/token",
          );
          await chooseContact(page, "choose-batch-token-target-contact");
          await tokenMetadata;
          assert.equal(await page.getByTestId("batch-token-target").inputValue(), recipient);
          assert.deepEqual(
            calls.slice(beforeTokenTargetSelection),
            [{ method: "GET", path: "/api/token" }],
            "Selecting a token-contract contact triggers only the existing bounded metadata read",
          );
          await chooseContact(page, "choose-batch-token-contact");
          assert.equal(await page.getByTestId("batch-token-recipient").inputValue(), recipient);
          await page.getByTestId("batch-back").click();

          await page.getByTestId("new-transaction").click();
          await page.getByTestId("new-send-tokens").click();
          const beforeSendSelection = calls.length;
          await page.getByTestId("choose-send-contact").click();
          await page.getByTestId("contact-picker-search").fill("Recipient");
          await page.getByTestId("contact-picker-option").filter({ hasText: recipient }).click();
          assert.equal(await page.getByTestId("transaction-to").inputValue(), recipient);
          assert.equal(
            calls.length,
            beforeSendSelection,
            "Recipient selection performs no API work",
          );
          await page.getByTestId("transaction-to").fill(rawTarget);
          assert.equal(await page.getByTestId("transaction-to").inputValue(), rawTarget);
          assert.equal(
            calls.length,
            beforeSendSelection,
            "Manual recipient entry performs no API work",
          );
          await chooseContact(page, "choose-send-contact");
          await page.getByTestId("cancel-transaction").click();
          await page.getByTestId("account-contacts-nav").click();
          // A deliberate recipient edit detaches the saved-contact intent. Even if
          // that old contact disappears, the explicit manual draft follows ordinary Core Review.
          await page
            .getByTestId("contact-row")
            .filter({ hasText: recipient })
            .getByTestId("send-to-contact")
            .click();
          assert.equal(await page.getByTestId("contact-send-label").count(), 1);
          await page.getByTestId("transaction-to").fill(rawTarget);
          assert.equal(await page.getByTestId("contact-send-label").count(), 0);
          await page.getByTestId("transaction-to").fill(recipient);
          assert.equal(
            await page.getByTestId("contact-send-label").count(),
            0,
            "Typing a saved address does not silently rebind the old contact intent",
          );
          const manualContacts = await page.evaluate(() =>
            localStorage.getItem("safu.contacts.v1"),
          );
          assert(manualContacts);
          await page.evaluate((recipientAddress) => {
            const raw = localStorage.getItem("safu.contacts.v1");
            if (!raw) throw new Error("Missing fixture contacts");
            const value: unknown = JSON.parse(raw);
            if (typeof value !== "object" || value === null)
              throw new Error("Invalid fixture contacts");
            const entries: unknown = Reflect.get(value, "contacts");
            if (!Array.isArray(entries)) throw new Error("Missing fixture contacts");
            localStorage.setItem(
              "safu.contacts.v1",
              JSON.stringify({
                schemaVersion: "safu.contacts.v1",
                contacts: entries.filter(
                  (entry) =>
                    typeof entry !== "object" ||
                    entry === null ||
                    Reflect.get(entry, "address") !== recipientAddress,
                ),
              }),
            );
          }, recipient);
          const manualReviewBefore = calls.length;
          await page.getByTestId("transaction-value").fill("0.1");
          await page.getByTestId("compose-proposal").click();
          await page.getByTestId("transaction-review").waitFor();
          assert.deepEqual(
            calls.slice(manualReviewBefore),
            [
              { method: "GET", path: "/api/safe" },
              { method: "POST", path: "/api/proposal/inspect" },
            ],
            "Explicit manual Review keeps the ordinary exact two-read path after detaching old contact",
          );
          assert.equal(wallet.length, 0);
          await checkMatchedReviewIdentity(page, calls, wallet, contactTabKey);
          await page.evaluate(
            (value) => localStorage.setItem("safu.contacts.v1", value),
            manualContacts,
          );
          await page.getByTestId("edit-transaction").click();
          await page.getByTestId("send-view").waitFor();
          assert.equal(await page.getByTestId("transaction-to").inputValue(), recipient);
          // Hold app RAF callbacks through Cancel so deferred return focus cannot
          // win the gap between fill's input focus and its separate text insertion.
          const returnFrames = await page.evaluateHandle<() => void>(String.raw`(() => {
            const request = window.requestAnimationFrame, cancel = window.cancelAnimationFrame;
            const pending = new Map();
            let next = 0, restored = false, flushQueued = false;
            const restore = () => {
              restored = true;
              window.requestAnimationFrame = request;
              window.cancelAnimationFrame = cancel;
              document.removeEventListener("focusin", onFocus, true);
            };
            function onFocus(event) {
              if (!(event.target instanceof HTMLInputElement) ||
                  event.target.dataset.testid !== "contacts-search" || flushQueued) return;
              flushQueued = true;
              // selectText may itself focus before its final input.focus call.
              // A microtask flush runs after both, before the next protocol input.
              queueMicrotask(() => {
                if (restored) return;
                const frames = [...pending.values()]; pending.clear(); restore();
                for (const callback of frames) callback(performance.now());
              });
            }
            window.requestAnimationFrame = (callback) => {
              if (pending.size >= 32) throw new Error("Unexpected Cancel RAF callback volume");
              const id = --next; pending.set(id, callback); return id;
            };
            window.cancelAnimationFrame = (id) => {
              if (!pending.delete(id)) cancel.call(window, id);
            };
            document.addEventListener("focusin", onFocus, true);
            return () => {
              const frames = [...pending.values()]; pending.clear(); restore();
              for (const callback of frames) request.call(window, callback);
            };
          })()`);
          try {
            await page.getByTestId("cancel-transaction").click();
            await page.getByTestId("contacts-page").waitFor();
            assert.equal(
              await page.evaluate((target) => {
                const active = document.activeElement;
                return (
                  active instanceof HTMLButtonElement &&
                  active.dataset.testid === "send-to-contact" &&
                  active.closest("li")?.textContent?.includes(target)
                );
              }, recipient),
              true,
              "Cancel restores Send focus before another input can be edited",
            );
            await page.getByTestId("contacts-search").fill("recipient");
            assert.equal(
              await page
                .getByTestId("contacts-search")
                .evaluate((input) => input === document.activeElement),
              true,
              "Typing keeps search focus after pending return frames are released",
            );
          } finally {
            try {
              await returnFrames.evaluate((release) => release());
            } finally {
              await returnFrames.dispose();
            }
          }
          // Remove the bound contact AFTER explicit Review has actually entered its
          // ordinary Safe GET, but BEFORE that response reaches the post-refresh guard.
          const inFlightContactsState = await page.evaluate(() => ({
            query: document.querySelector<HTMLInputElement>("[data-testid=contacts-search]")?.value,
            name: document.querySelector<HTMLInputElement>("[data-testid=contact-name]")?.value,
            address: document.querySelector<HTMLInputElement>("[data-testid=contact-address]")
              ?.value,
            error: document.querySelector("[data-testid=contact-error]")?.textContent,
            editorOpen: document
              .querySelector("[data-testid=contact-editor]")
              ?.hasAttribute("open"),
            stored: localStorage.getItem("safu.contacts.v1"),
          }));
          assert(inFlightContactsState.stored);
          assert.equal(inFlightContactsState.query, "recipient");
          const inFlightContactRow = page.getByTestId("contact-row").filter({ hasText: recipient });
          assert.equal(await inFlightContactRow.count(), 1);
          await inFlightContactRow.getByTestId("send-to-contact").click();
          await page.getByTestId("send-view").waitFor();
          assert.equal(await page.getByTestId("transaction-to").inputValue(), recipient);
          assert.equal(await page.getByTestId("contact-send-label").count(), 1);
          await page.getByTestId("transaction-value").fill("0.1");
          assert.equal(await page.getByTestId("send-review-error").count(), 0);
          const inFlightSendUrl = page.url(),
            inFlightBefore = calls.length;
          const inFlightWalletBefore = [...wallet];
          const heldContactRefresh = holdNextContactSafeRefresh();
          try {
            await Promise.all([
              page.getByTestId("compose-proposal").click(),
              heldContactRefresh.entered,
            ]);
            assert.deepEqual(
              calls.slice(inFlightBefore),
              [{ method: "GET", path: "/api/safe" }],
              "The actual Review Safe refresh is held; inspection has not started",
            );
            assert.equal(await page.getByTestId("transaction-review").count(), 0);
            assert.equal(await page.getByTestId("send-review-error").count(), 0);
            const removedContactCount = await page.evaluate((recipientAddress) => {
              const raw = localStorage.getItem("safu.contacts.v1");
              if (!raw) throw new Error("Missing contacts during held Safe refresh");
              const value: unknown = JSON.parse(raw);
              if (typeof value !== "object" || value === null || Array.isArray(value))
                throw new Error("Invalid controlled contacts object");
              const contacts: unknown = Reflect.get(value, "contacts");
              if (!Array.isArray(contacts)) throw new Error("Missing controlled contact entries");
              const selected = contacts.filter(
                (entry: unknown) =>
                  typeof entry === "object" &&
                  entry !== null &&
                  Reflect.get(entry, "chainId") === 31337 &&
                  Reflect.get(entry, "address") === recipientAddress,
              );
              if (selected.length !== 1)
                throw new Error("Expected exactly one bound current-network contact");
              localStorage.setItem(
                "safu.contacts.v1",
                JSON.stringify({
                  ...value,
                  contacts: contacts.filter(
                    (entry: unknown) =>
                      typeof entry !== "object" ||
                      entry === null ||
                      Reflect.get(entry, "chainId") !== 31337 ||
                      Reflect.get(entry, "address") !== recipientAddress,
                  ),
                }),
              );
              return selected.length;
            }, recipient);
            assert.equal(removedContactCount, 1);
            assert.notEqual(
              await page.evaluate(() => localStorage.getItem("safu.contacts.v1")),
              inFlightContactsState.stored,
            );
            heldContactRefresh.release();
            await page
              .getByTestId("send-review-error")
              .filter({ hasText: "contact or Safe context changed" })
              .waitFor();
            assert.equal(await page.getByTestId("transaction-review").count(), 0);
            assert.equal(await page.getByTestId("transaction-value").inputValue(), "0.1");
            assert.equal(await page.getByTestId("transaction-to").inputValue(), recipient);
            assert.equal(page.url(), inFlightSendUrl);
            assert.deepEqual(
              calls.slice(inFlightBefore),
              [{ method: "GET", path: "/api/safe" }],
              "Contact removal during Safe refresh refuses before inspect or any second API wave",
            );
            assert.deepEqual(wallet, inFlightWalletBefore);
          } finally {
            heldContactRefresh.dispose();
            await page.evaluate(
              (value) => localStorage.setItem("safu.contacts.v1", value),
              inFlightContactsState.stored,
            );
          }
          await page.getByTestId("cancel-transaction").click();
          await page.getByTestId("contacts-page").waitFor();
          assert.equal(new URL(page.url()).pathname, `${base}/contacts`);
          assert.deepEqual(
            await page.evaluate(() => ({
              query: document.querySelector<HTMLInputElement>("[data-testid=contacts-search]")
                ?.value,
              name: document.querySelector<HTMLInputElement>("[data-testid=contact-name]")?.value,
              address: document.querySelector<HTMLInputElement>("[data-testid=contact-address]")
                ?.value,
              error: document.querySelector("[data-testid=contact-error]")?.textContent,
              editorOpen: document
                .querySelector("[data-testid=contact-editor]")
                ?.hasAttribute("open"),
              stored: localStorage.getItem("safu.contacts.v1"),
            })),
            inFlightContactsState,
            "Race refusal and Cancel restore the existing Contacts state exactly",
          );
          assert.equal(
            calls.length,
            inFlightBefore + 1,
            "Exactly one deliberate GET per context is added by the race",
          );
          assert.deepEqual(wallet, inFlightWalletBefore);
          const directSendBefore = calls.length;
          await page
            .getByTestId("contact-row")
            .filter({ hasText: recipient })
            .getByTestId("send-to-contact")
            .click();
          assert.equal(await page.getByTestId("transaction-to").inputValue(), recipient);
          assert.equal(await page.getByTestId("transaction-value").inputValue(), "");
          assert.equal(
            calls.length,
            directSendBefore,
            "Direct Contacts Send opens without API work",
          );
          await page.getByTestId("transaction-value").fill("0.1");
          await page.getByTestId("compose-proposal").click();
          await page.getByTestId("transaction-review").waitFor();
          assert.deepEqual(
            calls.slice(directSendBefore),
            [
              { method: "GET", path: "/api/safe" },
              { method: "POST", path: "/api/proposal/inspect" },
            ],
            "Bound Contacts Review adds only the ordinary explicit Safe/inspect wave",
          );
          await checkMatchedReviewIdentity(page, calls, wallet, contactTabKey);
          if (width === 1280 || width === 390) {
            const path = resolve(output, `${engine.name()}-${width}-matched-compose-review.png`);
            await page.screenshot({ path, fullPage: true });
            captured.push({ state: "matched-compose-review", path });
          }
          const reviewIdentity = page.locator(".transaction-explanation .address-identity").first();
          await reviewIdentity.getByText("Recipient treasury updated", { exact: true }).waitFor();
          assert.ok((await reviewIdentity.textContent())?.includes(recipient));
          const reviewedHash = (await page.getByTestId("proposal-hash").textContent())?.trim();

          const peer = await context.newPage();
          await peer.goto(origin);
          await peer.waitForFunction(
            () =>
              document.querySelector<HTMLButtonElement>("[data-testid=saved-safe-card]")
                ?.disabled === false,
          );
          const beforeRemoteLabel = calls.length;
          await peer.evaluate(
            ({ owner: currentOwner, recipient: currentRecipient }) => {
              localStorage.setItem(
                "safu.contacts.v1",
                JSON.stringify({
                  schemaVersion: "safu.contacts.v1",
                  contacts: [
                    { chainId: 31337, address: currentOwner, name: "Operations owner" },
                    { chainId: 31337, address: currentRecipient, name: "Recipient renamed" },
                  ],
                }),
              );
            },
            { owner, recipient },
          );
          await reviewIdentity.getByText("Recipient renamed", { exact: true }).waitFor();
          assert.ok((await reviewIdentity.textContent())?.includes(recipient));
          assert.equal(
            (await page.getByTestId("proposal-hash").textContent())?.trim(),
            reviewedHash,
            "Advisory label updates do not mutate the reviewed proposal",
          );
          assert.equal(calls.length, beforeRemoteLabel, "Remote label updates perform no API work");
          assert.equal(wallet.length, 0);

          await page.getByTestId("account-contacts-nav").click();
          await page.getByTestId("contacts-search").fill("");
          const recipientRow = page.getByTestId("contact-row").filter({ hasText: recipient });
          // Reuse this existing peer and context. A real storage event removes the
          // original Send target while its form is open; no synthetic React state.
          const missingReturnCalls = [...calls],
            missingReturnWallet = [...wallet];
          await page.getByTestId("contacts-search").fill("recipient");
          const missingReturnSnapshot = () =>
            page.evaluate(() => ({
              query: document.querySelector<HTMLInputElement>("[data-testid=contacts-search]")
                ?.value,
              name: document.querySelector<HTMLInputElement>("[data-testid=contact-name]")?.value,
              address: document.querySelector<HTMLInputElement>("[data-testid=contact-address]")
                ?.value,
              error: document.querySelector("[data-testid=contact-error]")?.textContent,
              editorOpen: document
                .querySelector("[data-testid=contact-editor]")
                ?.hasAttribute("open"),
              stored: localStorage.getItem("safu.contacts.v1"),
            }));
          const missingReturnBefore = await missingReturnSnapshot();
          assert(missingReturnBefore.stored);
          assert.equal(missingReturnBefore.query, "recipient");
          assert.equal(await recipientRow.count(), 1);
          await recipientRow.getByTestId("send-to-contact").click();
          await page.getByTestId("send-view").waitFor();
          const pickerAmountBefore = await page.getByTestId("transaction-value").inputValue();
          await page.getByTestId("transaction-value").fill("0.1");
          assert.equal(await page.getByTestId("compose-proposal").isEnabled(), true);
          await page.getByTestId("choose-send-contact").click();
          await page.getByTestId("contact-picker").waitFor();
          await page.getByTestId("contact-picker-search").fill("recipient");
          const missingReturnOption = page
            .getByTestId("contact-picker-option")
            .filter({ hasText: recipient });
          assert.equal(await missingReturnOption.count(), 1);
          assert.equal(await missingReturnOption.isVisible(), true);
          // Reuse the ORIGINAL peer's real storage delivery; no new context or
          // page. Restore exact bytes before the original removal/focus scenario.
          const browseExtras = Array.from({ length: 9 }, (_, index) => ({
            chainId: 31337,
            address: getAddress(numberToHex(2000 + index, { size: 20 })),
            name: `Browse ${String(index + 1).padStart(2, "0")}`,
          }));
          let originalCurrentCount = 0;
          await page.locator(".send-form").evaluate((form) => {
            Reflect.set(window, "contactsPickerSubmitCount", 0);
            const observe = {
              handleEvent() {
                Reflect.set(
                  window,
                  "contactsPickerSubmitCount",
                  Number(Reflect.get(window, "contactsPickerSubmitCount")) + 1,
                );
              },
            };
            form.addEventListener("submit", observe);
            Reflect.set(window, "disposeContactsPickerSubmit", () =>
              form.removeEventListener("submit", observe),
            );
          });
          try {
            const counts = await peer.evaluate(
              ({ stored, extra }) => {
                const value: unknown = JSON.parse(stored);
                if (!value || typeof value !== "object")
                  throw new Error("Missing current contacts fixture");
                const entries: unknown = Reflect.get(value, "contacts");
                if (!Array.isArray(entries)) throw new Error("Missing contacts array");
                const original = entries.filter(
                  (entry: unknown) =>
                    entry && typeof entry === "object" && Reflect.get(entry, "chainId") === 31337,
                ).length;
                localStorage.setItem(
                  "safu.contacts.v1",
                  JSON.stringify({ ...value, contacts: [...entries, ...extra] }),
                );
                return { original, expanded: original + extra.length };
              },
              { stored: missingReturnBefore.stored, extra: browseExtras },
            );
            originalCurrentCount = counts.original;
            knownContactsBrowseCount = counts.expanded;
            assert.ok(counts.expanded > 8 && counts.expanded <= 64);
            const picker = page.getByTestId("contact-picker");
            const search = page.getByTestId("contact-picker-search");
            const options = picker.getByTestId("contact-picker-option");
            await search.fill("");
            await page.waitForFunction(
              (count) =>
                document.querySelectorAll("[data-testid=contact-picker-option]").length === count,
              counts.expanded,
            );
            const addresses = await options.locator("code").allTextContents();
            assert.ok(
              browseExtras.every((entry) => addresses.includes(entry.address)),
              "Every known match remains in the browsable list",
            );
            const list = picker.getByRole("list", { name: "Matching contacts", exact: true });
            const scroll = await list.evaluate((node) => ({
              full: node.scrollHeight,
              visible: node.clientHeight,
            }));
            assert.ok(
              scroll.full > scroll.visible,
              "The existing bounded contact collection scrolls",
            );
            await search.press("ArrowDown");
            assert.equal(
              await options.first().evaluate((node) => document.activeElement === node),
              true,
            );
            await options.first().press("End");
            const last = await options.last().evaluate((node) => {
              const row = node.getBoundingClientRect(),
                parent = node.closest("ul")?.getBoundingClientRect();
              return {
                focused: node === document.activeElement,
                inView: Boolean(parent && row.top >= parent.top && row.bottom <= parent.bottom + 1),
              };
            });
            assert.deepEqual(last, { focused: true, inView: true });
            await options.last().press("Home");
            assert.equal(
              await options.first().evaluate((node) => document.activeElement === node),
              true,
            );
            await search.focus();
            await search.press("Enter");
            assert.equal(
              await page.evaluate(() => Reflect.get(window, "contactsPickerSubmitCount")),
              0,
            );
            assert.equal(await picker.isVisible(), true);
            assert.equal(await page.getByTestId("transaction-to").inputValue(), recipient);
            assert.equal(await page.getByTestId("transaction-value").inputValue(), "0.1");
            assert.equal(await page.getByTestId("transaction-review").count(), 0);
            assert.deepEqual(
              calls,
              missingReturnCalls,
              "Browsing/keyboard/search Enter adds no API work",
            );
            assert.deepEqual(wallet, missingReturnWallet);
            const lastBrowse = browseExtras.at(-1);
            assert(lastBrowse);
            await search.fill(lastBrowse.address);
            assert.equal(await options.count(), 1);
            assert.equal((await options.locator("code").innerText()).trim(), lastBrowse.address);
            const filledEscapeDraft = {
              to: await page.getByTestId("transaction-to").inputValue(),
              amount: await page.getByTestId("transaction-value").inputValue(),
              data: await page.getByTestId("transaction-data").inputValue(),
            };
            assert.deepEqual(filledEscapeDraft, { to: recipient, amount: "0.1", data: "0x" });
            await search.press("Escape");
            await picker.waitFor({ state: "detached" });
            const choose = page.getByTestId("choose-send-contact");
            assert.equal(await choose.isEnabled(), true);
            assert.equal(
              await choose.evaluate((node) => node.isConnected && document.activeElement === node),
              true,
            );
            assert.equal(await choose.getAttribute("aria-expanded"), "false");
            assert.deepEqual(
              {
                to: await page.getByTestId("transaction-to").inputValue(),
                amount: await page.getByTestId("transaction-value").inputValue(),
                data: await page.getByTestId("transaction-data").inputValue(),
              },
              filledEscapeDraft,
              "Filled-search Escape dismisses without selecting or changing the draft",
            );
            assert.equal(
              await page.evaluate(() => Reflect.get(window, "contactsPickerSubmitCount")),
              0,
            );
            assert.equal(await page.getByTestId("transaction-review").count(), 0);
            assert.deepEqual(calls, missingReturnCalls, "Filled-search Escape adds no API work");
            assert.deepEqual(wallet, missingReturnWallet);
          } finally {
            await page.evaluate(() => {
              const dispose: unknown = Reflect.get(window, "disposeContactsPickerSubmit");
              if (typeof dispose === "function") dispose();
              Reflect.deleteProperty(window, "disposeContactsPickerSubmit");
              Reflect.deleteProperty(window, "contactsPickerSubmitCount");
            });
            if (await page.getByTestId("contact-picker").count())
              await page.getByRole("button", { name: "Close contact picker", exact: true }).click();
            if (await page.getByTestId("transaction-value").count())
              await page.getByTestId("transaction-value").fill(pickerAmountBefore);
            await peer.evaluate(
              (stored) => localStorage.setItem("safu.contacts.v1", stored),
              missingReturnBefore.stored,
            );
          }
          await page.getByTestId("choose-send-contact").click();
          await page.waitForFunction(
            (count) =>
              document.querySelectorAll("[data-testid=contact-picker-option]").length === count,
            originalCurrentCount,
          );
          await page.getByTestId("contact-picker-search").fill("recipient");
          assert.equal(await missingReturnOption.isVisible(), true);
          assert.equal(
            await page.getByTestId("transaction-value").inputValue(),
            pickerAmountBefore,
          );
          assert.equal(
            await peer.evaluate(() => localStorage.getItem("safu.contacts.v1")),
            missingReturnBefore.stored,
          );
          assert.deepEqual(calls, missingReturnCalls);
          assert.deepEqual(wallet, missingReturnWallet);
          try {
            const removedContacts = await peer.evaluate(
              ({ stored, address: recipientAddress }) => {
                const value: unknown = JSON.parse(stored);
                if (typeof value !== "object" || value === null)
                  throw new Error("Missing contacts snapshot for return-focus case");
                const entries: unknown = Reflect.get(value, "contacts");
                if (!Array.isArray(entries)) throw new Error("Missing saved contacts array");
                const kept = entries.filter(
                  (entry: unknown) =>
                    typeof entry !== "object" ||
                    entry === null ||
                    Reflect.get(entry, "chainId") !== 31337 ||
                    Reflect.get(entry, "address") !== recipientAddress,
                );
                if (kept.length !== entries.length - 1)
                  throw new Error(
                    "Return-focus case must remove exactly one current-chain contact",
                  );
                const next = JSON.stringify({ ...value, contacts: kept });
                localStorage.setItem("safu.contacts.v1", next);
                return next;
              },
              { stored: missingReturnBefore.stored, address: recipient },
            );
            // The formerly visible option disappearing proves provider delivery;
            // an already unmounted Contacts row would be a vacuous pre-Cancel check.
            await missingReturnOption.waitFor({ state: "detached" });
            assert.equal(await page.getByTestId("contact-picker").isVisible(), true);
            await page.getByRole("button", { name: "Close contact picker", exact: true }).click();
            await page.getByTestId("contact-picker").waitFor({ state: "detached" });
            await page.getByTestId("cancel-transaction").click();
            await page.getByTestId("contacts-page").waitFor();
            assert.equal(await recipientRow.count(), 0);
            assert.equal(
              await page
                .getByTestId("contacts-empty")
                .getByText("No contacts match this search.", { exact: true })
                .isVisible(),
              true,
            );
            assert.equal(await page.getByTestId("contacts-clear-search").count(), 1);
            assert.equal(
              await page
                .getByTestId("contacts-search")
                .evaluate((input) => input.isConnected && input === document.activeElement),
              true,
              "Missing return Send target synchronously falls back to local search",
            );
            assert.deepEqual(
              await missingReturnSnapshot(),
              { ...missingReturnBefore, stored: removedContacts },
              "Missing-target Cancel preserves query/editor/error and the genuine remote removal",
            );
            assert.deepEqual(calls, missingReturnCalls, "Missing-target recovery adds no API work");
            assert.deepEqual(wallet, missingReturnWallet);
          } finally {
            await peer.evaluate(
              (stored) => localStorage.setItem("safu.contacts.v1", stored),
              missingReturnBefore.stored,
            );
          }
          await recipientRow.waitFor();
          assert.deepEqual(await missingReturnSnapshot(), missingReturnBefore);
          assert.deepEqual(calls, missingReturnCalls);
          assert.deepEqual(wallet, missingReturnWallet);
          await page.getByTestId("contacts-search").fill("");
          await recipientRow.getByTestId("edit-contact").click();
          assert.equal(await editor.getAttribute("open"), "");
          await page.waitForFunction(
            () => document.querySelector("[data-testid=contact-name]") === document.activeElement,
          );
          assert.equal(await nameField.evaluate((node) => node === document.activeElement), true);

          await peer.evaluate(
            ({ owner: currentOwner, recipient: currentRecipient }) => {
              localStorage.setItem(
                "safu.contacts.v1",
                JSON.stringify({
                  schemaVersion: "safu.contacts.v1",
                  contacts: [
                    { chainId: 31337, address: currentOwner, name: "Operations owner" },
                    { chainId: 31337, address: currentRecipient, name: "Changed elsewhere" },
                  ],
                }),
              );
            },
            { owner, recipient },
          );
          await page.getByTestId("contact-row").filter({ hasText: "Changed elsewhere" }).waitFor();
          await page.getByTestId("contact-name").fill("Stale local edit");
          await page.getByTestId("save-contact").click();
          await page
            .getByTestId("contact-error")
            .filter({ hasText: "changed in another tab" })
            .waitFor();

          const staleError = await page.getByTestId("contact-error").innerText();
          await checkNoMatchRecovery(page, calls, wallet, contactTabKey);
          await editorSummary.focus();
          await page.keyboard.press("Enter");
          assert.equal(await editor.getAttribute("open"), null);
          assert.equal(await nameField.inputValue(), "Stale local edit");
          assert.equal(await page.getByTestId("contact-error").isVisible(), true);
          assert.equal(await page.getByTestId("contact-error").innerText(), staleError);
          await editorSummary.focus();
          await page.keyboard.press("Enter");
          await page.getByTestId("cancel-contact-edit").click();
          assert.equal(await editor.getAttribute("open"), null);
          assert.equal(await nameField.inputValue(), "");
          assert.equal(await page.getByTestId("contact-error").count(), 0);
          assert.equal(
            await editorSummary.evaluate((node) => node === document.activeElement),
            true,
          );
          await page.keyboard.press("Enter");

          await page.evaluate(() => {
            const original = Storage.prototype.setItem;
            Reflect.set(window, "restoreContactsStorage", () => {
              Storage.prototype.setItem = original;
              Reflect.deleteProperty(window, "restoreContactsStorage");
            });
            Storage.prototype.setItem = function (key: string, value: string) {
              if (key === "safu.contacts.v1") throw new Error("Controlled storage refusal");
              original.call(this, key, value);
            };
          });
          await page.getByTestId("contact-name").fill("Session addition");
          await page.getByTestId("contact-address").fill(rawTarget);
          await page.getByTestId("save-contact").click();
          await page.getByTestId("retry-save-contacts").waitFor();
          await checkNoMatchRecovery(page, calls, wallet, contactTabKey);
          await peer.evaluate(
            ({ owner: currentOwner, recipient: currentRecipient, other: peerContact }) => {
              localStorage.setItem(
                "safu.contacts.v1",
                JSON.stringify({
                  schemaVersion: "safu.contacts.v1",
                  contacts: [
                    { chainId: 31337, address: currentOwner, name: "Operations owner" },
                    { chainId: 31337, address: currentRecipient, name: "Changed elsewhere" },
                    { chainId: 10, address: peerContact, name: "Other-chain peer" },
                  ],
                }),
              );
            },
            { owner, recipient, other: otherChainContact },
          );
          await page.evaluate(() => {
            const restore: unknown = Reflect.get(window, "restoreContactsStorage");
            if (typeof restore === "function") restore();
          });
          await page.getByTestId("retry-save-contacts").click();
          await page.getByTestId("contacts-storage-warning").waitFor({ state: "hidden" });
          const merged = await page.evaluate(() => localStorage.getItem("safu.contacts.v1"));
          assert.ok(merged);
          assert.ok(merged.includes(rawTarget), "Retry keeps the session addition");
          assert.ok(merged.includes(otherChainContact), "Retry preserves an unrelated peer write");

          await page.evaluate(() => {
            const original = Storage.prototype.setItem;
            Reflect.set(window, "restoreContactsStorage", () => {
              Storage.prototype.setItem = original;
              Reflect.deleteProperty(window, "restoreContactsStorage");
            });
            Storage.prototype.setItem = function (key: string, value: string) {
              if (key === "safu.contacts.v1") throw new Error("Controlled storage refusal");
              original.call(this, key, value);
            };
          });
          await page.getByTestId("contact-name").fill("Dirty session addition");
          await page.getByTestId("contact-address").fill(dirtyContact);
          await page.getByTestId("save-contact").click();
          await page.getByTestId("retry-save-contacts").waitFor();
          await peer.evaluate(() => localStorage.setItem("safu.contacts.v1", "{broken"));
          await page.evaluate(() => {
            const restore: unknown = Reflect.get(window, "restoreContactsStorage");
            if (typeof restore === "function") restore();
          });
          await page.getByTestId("retry-save-contacts").click();
          await page.getByTestId("reset-contacts").waitFor();
          assert.equal(
            await page.evaluate(() => localStorage.getItem("safu.contacts.v1")),
            "{broken",
            "Retry leaves unreadable peer bytes untouched until explicit reset",
          );
          await page.getByTestId("reset-contacts").click();
          const repaired = await page.evaluate(() => localStorage.getItem("safu.contacts.v1"));
          assert.ok(repaired);
          const repairedInput: unknown = JSON.parse(repaired);
          assert.equal(
            typeof repairedInput === "object" && repairedInput !== null
              ? Reflect.get(repairedInput, "schemaVersion")
              : undefined,
            "safu.contacts.v1",
          );

          await editorSummary.focus();
          await page.keyboard.press("Enter");
          assert.equal(await editor.getAttribute("open"), null);
          assert.equal(
            await page.getByTestId("contact-row").count(),
            4,
            "Repair preserves the four current-network contacts",
          );
          assert.equal(await page.getByTestId("contacts-empty").count(), 0);
          assert.ok(
            repaired.includes(rawTarget) && repaired.includes(dirtyContact),
            "Repair preserves both session additions",
          );
          assert.ok(
            repaired.includes(otherChainContact),
            "Repair preserves the other network's contact",
          );
          assert.equal(await editorSummary.innerText(), "Add contact");
          assert.equal(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
            true,
          );
          if (profile === "full") {
            await page.screenshot({
              path: resolve(output, `${engine.name()}-${width}.png`),
              fullPage: true,
            });
            captured.push({
              state: "contacts-repaired",
              path: resolve(output, `${engine.name()}-${width}.png`),
            });
          }
          assert.deepEqual(
            captured.map((entry) => entry.state),
            profile === "full"
              ? [
                  "contacts-no-match",
                  "browser-data",
                  "contact-picker-open",
                  ...(width === 1280 || width === 390 ? ["matched-compose-review"] : []),
                  "contacts-repaired",
                ]
              : [
                  "contact-send-prefilled",
                  "contacts-cancel-restored",
                  ...(width === 1280 || width === 390 ? ["matched-compose-review"] : []),
                ],
          );
          await peer.close();
          results.push({
            profile,
            captured,
            engine: engine.name(),
            width,
            requests: calls,
            contactNavigationCrudRequests: 0,
            batchTokenTargetSelectionRequests: 1,
            sendSelectionRequests: 0,
            contactSendEntryCancelAndLocalRefusals: true,
            contactSendUsesExistingReviewWave: true,
            matchedComposeSafeDetails: true,
            detachedManualComposeSafeDetails: true,
            safeDetailsRequests: 0,
            explicitManualRecipientEditDetachesContactBinding: true,
            addedExplicitManualReviewRequests: 2,
            contactRemovedDuringSafeRefreshRefused: true,
            addedInFlightContactSafeRefreshRequests: 1,
            missingContactReturnFocusesSearch: true,
            missingContactReturnRequests: 0,
            remoteLabelRequests: 0,
            walletRequests: 0,
            disabledPickerLookupRequests,
            disabledPickerUsesActualParentDebounce: true,
            knownContactsBrowseCount,
            searchEnterNativeSubmits: 0,
            browserDataControls,
          });
        } finally {
          await context.close();
        }
      });
    } finally {
      await browser.close();
    }
  });
} finally {
  server.close();
}
currentContext = "aggregate";
assert.deepEqual(errors, []);
assert.deepEqual(external, []);
assert.deepEqual(wallet, []);
await writeFile(
  resolve(output, "report.json"),
  `${JSON.stringify({ profile, results, errors, external, wallet }, null, 2)}\n`,
);
console.log(`contacts browser acceptance passed (${profile}): ${output}`);
