import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, webkit, type Page } from "playwright";
import { getAddress, numberToHex } from "viem";
import {
  settleAutomaticAccountReads,
  unsupportedSafeImportFixture,
  unsupportedTokenDiscoveryFixture,
} from "./safe-import-fixture.js";

const project = fileURLToPath(new URL("../../..", import.meta.url));
const output = process.env.SAFU_BROWSER_DATA_REPORT;
if (!output || !isAbsolute(output) || !relative(project, output).startsWith(".."))
  throw new Error("Set SAFU_BROWSER_DATA_REPORT to an absolute scratch directory outside the repo");
await mkdir(output, { recursive: true });
const dist = resolve(project, "apps/app/dist");
const safe = getAddress(numberToHex(100, { size: 20 }));
const owner = getAddress(numberToHex(101, { size: 20 }));
const addedSafe = getAddress(numberToHex(102, { size: 20 }));
const partialSafe = getAddress(numberToHex(103, { size: 20 }));
const contact = getAddress(numberToHex(201, { size: 20 }));
const addedContact = getAddress(numberToHex(202, { size: 20 }));
const peerContact = getAddress(numberToHex(203, { size: 20 }));
const partialContact = getAddress(numberToHex(204, { size: 20 }));
const savedKey = "safu.saved-safes.v1";
const contactsKey = "safu.contacts.v1";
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

const transfer = (inputs: {
  safes?: { chainId: number; safe: string; name: string }[];
  contacts?: { chainId: number; address: string; name: string }[];
}) => ({
  name: "safu-browser-data.json",
  mimeType: "application/json",
  buffer: Buffer.from(
    JSON.stringify({
      schemaVersion: "safu.browser-data.v1",
      safes: inputs.safes ?? [],
      contacts: inputs.contacts ?? [],
    }),
  ),
});

async function serial<T>(values: readonly T[], action: (value: T) => Promise<void>) {
  await values.reduce<Promise<void>>(async (previous, value) => {
    await previous;
    await action(value);
  }, Promise.resolve());
}

async function stored(page: Page) {
  return page.evaluate(
    ({ saved, contacts }) => ({
      safes: localStorage.getItem(saved),
      contacts: localStorage.getItem(contacts),
    }),
    { saved: savedKey, contacts: contactsKey },
  );
}

try {
  await serial([chromium, webkit], async (engine) => {
    const browser = await engine.launch();
    try {
      await serial([390, 1280], async (width) => {
        const context = await browser.newContext({ viewport: { width, height: 900 } });
        const calls: { method: string; path: string }[] = [];
        try {
          await context.exposeFunction("browserDataWallet", (input: unknown) => wallet.push(input));
          await context.addInitScript(
            ({ seededSafe, seededOwner, seededContact, saved, contacts }) => {
              if (localStorage.getItem(saved) === null)
                localStorage.setItem(
                  saved,
                  JSON.stringify({
                    schemaVersion: saved,
                    safes: [{ chainId: 31337, safe: seededSafe, name: "Current Safe" }],
                  }),
                );
              if (localStorage.getItem(contacts) === null)
                localStorage.setItem(
                  contacts,
                  JSON.stringify({
                    schemaVersion: contacts,
                    contacts: [
                      { chainId: 31337, address: seededOwner, name: "Operations owner" },
                      { chainId: 31337, address: seededContact, name: "Current contact" },
                    ],
                  }),
                );
              Reflect.set(window, "ethereum", {
                on() {},
                removeListener() {},
                async request(input: unknown) {
                  const bridge: unknown = Reflect.get(window, "browserDataWallet");
                  if (typeof bridge === "function") await bridge(input);
                  throw new Error("Browser-data acceptance must never request wallet permission");
                },
              });
            },
            {
              seededSafe: safe,
              seededOwner: owner,
              seededContact: contact,
              saved: savedKey,
              contacts: contactsKey,
            },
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
            assert.ok(calls.length <= 12, "Browser-data acceptance has a finite API budget");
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
            if (url.pathname === "/api/safe")
              return route.fulfill({
                json: {
                  chainId: 31337,
                  safe,
                  version: "1.5.0",
                  blockNumber: "123",
                  nonce: "7",
                  owners: [owner],
                  threshold: 1,
                },
              });
            if (url.pathname === "/api/balance")
              return route.fulfill({
                json: { chainId: 31337, safe, blockNumber: "123", balance: "1" },
              });
            if (url.pathname === "/api/safe-import")
              return route.fulfill({ json: unsupportedSafeImportFixture(url) });
            if (url.pathname === "/api/token-discovery")
              return route.fulfill({ status: 400, json: unsupportedTokenDiscoveryFixture(url) });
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
          await page.getByTestId("manage-safes").click();
          await page.getByTestId("manage-safes-view").waitFor();
          const transferPanel = page.getByTestId("browser-data-transfer");
          const importDetails = transferPanel.getByTestId("browser-data-import");
          const importSummary = importDetails.locator(":scope > summary");
          const importInput = transferPanel.getByTestId("browser-data-file");
          const retainedImportInput = await importInput.elementHandle();
          assert.ok(retainedImportInput);
          assert.equal(await importDetails.getAttribute("open"), null);
          assert.equal(await importInput.isVisible(), false);
          assert.equal(
            await transferPanel.getByRole("button", { name: "Export JSON" }).isVisible(),
            true,
          );
          assert.equal(await transferPanel.locator(".browser-data-boundary").isVisible(), true);
          const beforeLocalWork = calls.length;
          const downloadPromise = page.waitForEvent("download");
          await transferPanel.getByRole("button", { name: "Export JSON" }).click();
          const download = await downloadPromise;
          const downloadPath = await download.path();
          assert.ok(downloadPath);
          const exported: unknown = JSON.parse(await readFile(downloadPath, "utf8"));
          assert.deepEqual(exported, {
            schemaVersion: "safu.browser-data.v1",
            safes: [{ chainId: 31337, safe, name: "Current Safe" }],
            contacts: [
              { chainId: 31337, address: owner, name: "Operations owner" },
              { chainId: 31337, address: contact, name: "Current contact" },
            ],
          });

          const importFile = transfer({
            safes: [
              { chainId: 31337, safe, name: "Imported Safe" },
              { chainId: 31337, safe: addedSafe, name: "Added Safe" },
            ],
            contacts: [
              { chainId: 31337, address: contact, name: "Imported contact" },
              { chainId: 31337, address: addedContact, name: "Added contact" },
            ],
          });
          const beforePreview = await stored(page);
          await transferPanel.getByRole("button", { name: "Export JSON" }).focus();
          await page.keyboard.press(
            engine.name() === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab",
          );
          assert.equal(
            await importSummary.evaluate((node) => node === document.activeElement),
            true,
          );
          await page.keyboard.press("Enter");
          await importInput.waitFor();
          await importInput.setInputFiles(importFile);
          const importPreview = transferPanel.getByTestId("browser-data-preview");
          await importPreview.waitFor();
          const previewText = await importPreview.innerText();
          const selectedImportFile = await importInput.evaluateHandle((input) => {
            if (!(input instanceof HTMLInputElement))
              throw new Error("Expected the native file input");
            const selected = input.files?.item(0);
            if (!selected) throw new Error("Expected the selected import file");
            return selected;
          });
          await importSummary.focus();
          await page.keyboard.press("Enter");
          assert.equal(await importDetails.getAttribute("open"), null);
          assert.equal(await importInput.isVisible(), false);
          assert.equal(
            await importPreview.isVisible(),
            true,
            "Import decisions stay visible when the chooser is closed",
          );
          assert.equal(await importPreview.innerText(), previewText);
          assert.equal(
            await importPreview.evaluate((node) => node.closest(".browser-data-import") === null),
            true,
          );
          assert.equal(await transferPanel.getByTestId("apply-browser-data").isVisible(), true);
          assert.equal(
            await importPreview.getByRole("button", { name: "Cancel", exact: true }).isVisible(),
            true,
          );
          assert.equal(
            await importInput.evaluate(
              (input, selected) =>
                input instanceof HTMLInputElement && input.files?.item(0) === selected,
              selectedImportFile,
            ),
            true,
            "Collapsing the chooser keeps the selected File object",
          );
          assert.deepEqual(await stored(page), beforePreview);
          assert.equal(
            calls.length,
            beforeLocalWork,
            "Import disclosure and preview add no API calls",
          );
          assert.deepEqual(wallet, []);
          await page.keyboard.press("Enter");
          await importInput.waitFor();
          assert.equal(
            await retainedImportInput.evaluate(
              (node) => node === document.querySelector("[data-testid=browser-data-file]"),
            ),
            true,
            "The native file input stays mounted across close and reopen",
          );
          assert.equal(await importPreview.innerText(), previewText);
          await selectedImportFile.dispose();
          assert.deepEqual(
            await stored(page),
            beforePreview,
            "Preview performs zero storage writes",
          );
          assert.equal(
            await transferPanel.getByTestId("replace-browser-data-names").isChecked(),
            false,
          );
          await transferPanel.getByTestId("apply-browser-data").click();
          await transferPanel
            .getByTestId("browser-data-status")
            .filter({ hasText: "were imported" })
            .waitFor();
          let current = await stored(page);
          assert.ok(current.safes?.includes(addedSafe));
          assert.ok(current.safes?.includes("Current Safe"));
          assert.equal(current.safes?.includes("Imported Safe"), false);
          assert.ok(current.contacts?.includes(addedContact));
          assert.ok(current.contacts?.includes("Current contact"));
          assert.equal(current.contacts?.includes("Imported contact"), false);

          await transferPanel.getByTestId("browser-data-file").setInputFiles(importFile);
          await transferPanel.getByTestId("browser-data-preview").waitFor();
          await transferPanel.getByTestId("replace-browser-data-names").check();
          await transferPanel.getByTestId("apply-browser-data").click();
          await transferPanel.getByTestId("browser-data-status").waitFor();
          current = await stored(page);
          assert.ok(current.safes?.includes("Imported Safe"));
          assert.ok(current.contacts?.includes("Imported contact"));

          const peer = await context.newPage();
          await peer.goto(`${origin}/favicon.svg`);
          const staleFile = transfer({
            safes: [{ chainId: 31337, safe: partialSafe, name: "Stale addition" }],
            contacts: [{ chainId: 31337, address: partialContact, name: "Stale contact" }],
          });
          await transferPanel.getByTestId("browser-data-file").setInputFiles(staleFile);
          await transferPanel.getByTestId("browser-data-preview").waitFor();
          await peer.evaluate(
            ({ key, newContact }) => {
              const raw = localStorage.getItem(key);
              if (!raw) throw new Error("Contacts fixture is missing");
              const value: unknown = JSON.parse(raw);
              if (typeof value !== "object" || value === null)
                throw new Error("Invalid contacts fixture");
              const rows: unknown = Reflect.get(value, "contacts");
              if (!Array.isArray(rows)) throw new Error("Invalid contacts rows");
              rows.push({ chainId: 31337, address: newContact, name: "Peer contact" });
              localStorage.setItem(key, JSON.stringify(value));
            },
            { key: contactsKey, newContact: peerContact },
          );
          await page.waitForFunction(
            ({ key, expected }) => localStorage.getItem(key)?.includes(expected) === true,
            { key: contactsKey, expected: peerContact },
          );
          await transferPanel.getByTestId("apply-browser-data").click();
          await transferPanel
            .getByTestId("browser-data-error")
            .filter({ hasText: "changed after preview" })
            .waitFor();
          current = await stored(page);
          assert.equal(
            current.safes?.includes(partialSafe),
            false,
            "A stale preview writes neither key",
          );
          assert.ok(
            current.contacts?.includes(peerContact),
            "A stale preview preserves the peer write",
          );
          assert.equal(
            await transferPanel.getByTestId("browser-data-preview").count(),
            0,
            "A stale preview is removed before the file can be reviewed again",
          );
          assert.equal(
            await transferPanel.getByTestId("browser-data-file").inputValue(),
            "",
            "The refused file is cleared so the same native file can be selected again",
          );

          await transferPanel.getByTestId("browser-data-file").setInputFiles(staleFile);
          await transferPanel.getByTestId("browser-data-preview").waitFor();
          assert.deepEqual(
            await stored(page),
            current,
            "Selecting the refused file again creates a fresh preview without writing",
          );
          await page.evaluate((key) => {
            const original = Storage.prototype.setItem;
            Reflect.set(window, "restoreBrowserDataStorage", () => {
              Storage.prototype.setItem = original;
              Reflect.deleteProperty(window, "restoreBrowserDataStorage");
            });
            Storage.prototype.setItem = function (name: string, value: string) {
              if (name === key) throw new Error("Controlled Contacts write refusal");
              original.call(this, name, value);
            };
          }, contactsKey);
          await transferPanel.getByTestId("apply-browser-data").click();
          await transferPanel
            .getByTestId("browser-data-status")
            .filter({ hasText: "Saved Safes were imported. Contacts could not be saved" })
            .waitFor();
          await page.evaluate(() => {
            const restore: unknown = Reflect.get(window, "restoreBrowserDataStorage");
            if (typeof restore === "function") restore();
          });
          current = await stored(page);
          assert.ok(
            current.safes?.includes(partialSafe),
            "The successful Safe write is not rolled back",
          );
          assert.equal(current.contacts?.includes(partialContact), false);

          const beforeMalformed = await stored(page);
          await transferPanel.getByTestId("browser-data-file").setInputFiles({
            name: "future.json",
            mimeType: "application/json",
            buffer: Buffer.from(
              JSON.stringify({ schemaVersion: "safu.browser-data.v2", safes: [], contacts: [] }),
            ),
          });
          await transferPanel.getByTestId("browser-data-error").waitFor();
          assert.deepEqual(
            await stored(page),
            beforeMalformed,
            "A refused file leaves both bytes unchanged",
          );
          const invalidRows = [
            {
              file: transfer({ safes: [{ chainId: 31337, safe, name: "Treasury\u202eName" }] }),
              message: "Safes in this browser-data file are invalid. Check addresses and names.",
            },
            {
              file: transfer({ contacts: [{ chainId: 31337, address: "invalid", name: "Bad" }] }),
              message: "Contacts in this browser-data file are invalid. Check addresses and names.",
            },
            {
              file: transfer({ safes: [{ chainId: 31337, safe: "invalid", name: "Bad" }] }),
              message: "Safes in this browser-data file are invalid. Check addresses and names.",
            },
          ];
          await invalidRows.reduce(async (previous, invalid) => {
            await previous;
            await transferPanel.getByTestId("browser-data-file").setInputFiles(invalid.file);
            const alert = transferPanel.getByTestId("browser-data-error");
            await alert.filter({ hasText: invalid.message }).waitFor();
            assert.equal(await alert.innerText(), invalid.message);
            assert.equal(await transferPanel.getByTestId("browser-data-preview").count(), 0);
            assert.equal((await transferPanel.innerText()).includes("\u202e"), false);
            assert.deepEqual(await stored(page), beforeMalformed);
          }, Promise.resolve());
          await importSummary.focus();
          await page.keyboard.press("Enter");
          assert.equal(await importDetails.getAttribute("open"), null);
          const refusedImport = transferPanel.getByTestId("browser-data-error");
          assert.equal(
            await refusedImport.isVisible(),
            true,
            "A refused import stays visible with the chooser closed",
          );
          assert.equal(
            await refusedImport.evaluate((node) => node.closest(".browser-data-import") === null),
            true,
          );
          assert.deepEqual(await stored(page), beforeMalformed);
          assert.equal(
            calls.length,
            beforeLocalWork,
            "All export and import interactions are offline",
          );

          await page.locator(".back-link").click();
          await page.locator(`[data-testid=saved-safe-card][data-safe-address='${safe}']`).click();
          await settleAutomaticAccountReads(page);
          const beforeContacts = calls.length;
          await page.getByTestId("account-contacts-nav").click();
          await page.getByTestId("contacts-page").waitFor();
          const browserDataDetails = page.locator("details.browser-data-entry");
          await browserDataDetails.locator(":scope > summary").click();
          await browserDataDetails.getByTestId("browser-data-transfer").waitFor();
          assert.equal(
            calls.length,
            beforeContacts,
            "Opening browser-data UI performs no API work",
          );
          const beforeUnreadable = await stored(page);
          await peer.evaluate((key) => localStorage.setItem(key, "{unreadable"), contactsKey);
          await page
            .getByTestId("contacts-page")
            .getByText(/Saved contacts could not be read/)
            .waitFor();
          const recoveryDownload = page.waitForEvent("download");
          await browserDataDetails.getByRole("button", { name: "Export JSON" }).click();
          const recoveredPath = await (await recoveryDownload).path();
          assert.ok(recoveredPath);
          const recovered: unknown = JSON.parse(await readFile(recoveredPath, "utf8"));
          assert.ok(typeof recovered === "object" && recovered !== null);
          const previousContacts: unknown = JSON.parse(beforeUnreadable.contacts ?? "null");
          assert.ok(typeof previousContacts === "object" && previousContacts !== null);
          assert.deepEqual(
            Reflect.get(recovered, "contacts"),
            Reflect.get(previousContacts, "contacts"),
          );
          await browserDataDetails
            .getByTestId("browser-data-status")
            .filter({
              hasText: "Unreadable saved data was not included",
            })
            .waitFor();
          assert.equal((await stored(page)).contacts, "{unreadable");
          assert.equal(calls.length, beforeContacts, "Recovery export adds no API work");
          assert.equal(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
            true,
            "Browser-data controls do not overflow the viewport",
          );
          assert.deepEqual(wallet, []);
          await page.screenshot({
            path: resolve(output, `${engine.name()}-${width}.png`),
            fullPage: true,
          });
          await (
            width < 620 ? page.locator(".mobile-home") : page.getByTestId("account-home")
          ).click();
          await page.getByTestId("manage-safes").click();
          await page.getByTestId("manage-safes-view").waitFor();
          const beforeNameRecovery = calls.length;
          const originalBookmarks = JSON.stringify(
            {
              schemaVersion: savedKey,
              safes: [
                { chainId: 31337, safe, name: "Treasury\u202eName" },
                { chainId: 31337, safe: addedSafe, name: "Peer Safe" },
              ],
            },
            null,
            2,
          );
          await peer.evaluate(({ key, text }) => localStorage.setItem(key, text), {
            key: savedKey,
            text: originalBookmarks,
          });
          const nameRecovery = page.getByTestId("bookmark-recovery");
          await nameRecovery.getByRole("button", { name: "Review stored bookmarks" }).click();
          await nameRecovery.getByText("Treasury\\u202eName", { exact: true }).waitFor();
          assert.equal((await nameRecovery.innerText()).includes("\u202e"), false);
          assert.equal((await stored(page)).safes, originalBookmarks);
          const rawDownload = page.waitForEvent("download");
          await nameRecovery
            .getByRole("button", { name: "Download original bookmark data" })
            .click();
          const rawPath = await (await rawDownload).path();
          assert.ok(rawPath);
          assert.equal(await readFile(rawPath, "utf8"), originalBookmarks);
          await nameRecovery.getByLabel("Replacement name").fill("Recovered treasury");
          assert.equal((await stored(page)).safes, originalBookmarks);
          assert.equal(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
            true,
          );
          await page.screenshot({
            path: resolve(output, `${engine.name()}-${width}-bookmark-recovery.png`),
            fullPage: true,
          });
          await nameRecovery.getByRole("button", { name: "Save repaired names" }).focus();
          await page.keyboard.press("Enter");
          await page.getByText("Stored Safe names were repaired.", { exact: false }).waitFor();
          assert.deepEqual(JSON.parse((await stored(page)).safes ?? "null"), {
            schemaVersion: savedKey,
            safes: [
              { chainId: 31337, safe, name: "Recovered treasury" },
              { chainId: 31337, safe: addedSafe, name: "Peer Safe" },
            ],
          });
          assert.equal(await page.getByTestId("manage-safe-row").count(), 2);
          assert.equal((await stored(page)).contacts, "{unreadable");
          assert.equal(calls.length, beforeNameRecovery, "Name repair adds no API work");
          assert.deepEqual(wallet, []);
          assert.equal(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
            true,
          );
          results.push({
            engine: engine.name(),
            width,
            localDataApiCalls: 0,
            totalApiCalls: calls.length,
            stalePreviewRefused: true,
            partialWriteReported: true,
            exactBookmarkRecovery: true,
            walletCalls: 0,
          });
          await peer.close();
        } finally {
          await context.close();
        }
      });
    } finally {
      await browser.close();
    }
  });
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  assert.deepEqual(wallet, []);
  await writeFile(
    resolve(output, "report.json"),
    `${JSON.stringify({ results, errors, external, walletCalls: wallet.length }, null, 2)}\n`,
  );
  console.log(JSON.stringify({ contexts: results.length, errors: 0, external: 0, walletCalls: 0 }));
} finally {
  server.close();
  await once(server, "close");
}
