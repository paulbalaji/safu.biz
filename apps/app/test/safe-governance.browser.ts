import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, webkit, type BrowserContext, type Locator, type Page } from "playwright";
import {
  browserSimulationRequestSchema,
  createSafeGovernancePlan,
  encodeExecuteTransaction,
  parseProposal,
  safeTypedData,
  validateAndPackSignatures,
  type SafeStateSnapshot,
} from "@safu/core";
import { numberToHex, toEventSelector } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  unsupportedSafeImportFixture,
  unsupportedTokenDiscoveryFixture,
} from "./safe-import-fixture.js";
import { unavailableSafeExtensionsFixture } from "./safe-extensions-fixture.js";
import {
  parseProposalApprovalHandoff,
  verifyProposalApprovalHandoff,
} from "../src/proposal-approval-handoff.js";

// Built-app lifecycle witness with controlled account reads and real local EOA signatures.
// Foundry independently proves the same calls against every pinned Safe/SafeL2 release.
const project = fileURLToPath(new URL("../../..", import.meta.url));
const dist = resolve(project, "apps/app/dist");
const outputPath = process.env.SAFU_GOVERNANCE_SCREENSHOTS;
if (!outputPath || !isAbsolute(outputPath) || !relative(project, outputPath).startsWith(".."))
  throw new Error("Set SAFU_GOVERNANCE_SCREENSHOTS to an absolute scratch directory");
const output = outputPath;
await mkdir(output, { recursive: true });
const engineName = process.env.SAFU_GOVERNANCE_BROWSER ?? "chromium";
if (engineName !== "chromium" && engineName !== "webkit")
  throw new Error("SAFU_GOVERNANCE_BROWSER must be chromium or webkit");
const engine = engineName === "webkit" ? webkit : chromium;

const safe = "0x4444444444444444444444444444444444444444";
const secondSafe = "0x6666666666666666666666666666666666666666";
const alice = privateKeyToAccount(numberToHex(1, { size: 32 }));
const bob = privateKeyToAccount(numberToHex(2, { size: 32 }));
const carol = privateKeyToAccount(numberToHex(3, { size: 32 }));
const payer = privateKeyToAccount(numberToHex(4, { size: 32 }));
const dora = privateKeyToAccount(numberToHex(5, { size: 32 }));
const basis: SafeStateSnapshot = {
  chainId: 31337,
  safe,
  blockNumber: "123",
  version: "1.5.0",
  nonce: "7",
  owners: [alice.address, carol.address, bob.address],
  threshold: 2,
};
const governance = createSafeGovernancePlan({
  state: basis,
  change: { kind: "remove_owner", owner: carol.address, threshold: 2 },
});
const approvals = await Promise.all(
  [alice, bob].map(async (owner) => ({
    owner: owner.address,
    signature: await owner.signTypedData(safeTypedData(governance.proposal)),
  })),
);
const packed = await validateAndPackSignatures(
  governance.proposal,
  approvals,
  basis.owners,
  basis.threshold,
);
const blockHash = numberToHex(123, { size: 32 });
const sentHash = numberToHex(999, { size: 32 });

const server = createServer(async (request, response) => {
  const pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
  const file = resolve(
    dist,
    pathname === "/" || !extname(pathname) ? "index.html" : `.${pathname}`,
  );
  if (relative(dist, file).startsWith("..")) return void response.writeHead(400).end();
  try {
    const mime: Record<string, string> = {
      ".html": "text/html",
      ".js": "text/javascript",
      ".css": "text/css",
      ".svg": "image/svg+xml",
      ".woff2": "font/woff2",
    };
    const body = await readFile(file);
    response.writeHead(200, { "Content-Type": mime[extname(file)] ?? "application/octet-stream" });
    response.end(body);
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
const results: unknown[] = [];

type Mode = "current" | "order-drift" | "threshold-drift";
interface Gate {
  path: string;
  occurrence: number;
  started: Promise<void>;
  release(): void;
}
interface Control {
  mode: Mode;
  allowSend: boolean;
  executed: boolean;
  gate?: Gate;
  safePolicy?: SafeStateSnapshot;
  counts: Record<string, number>;
  calls: { path: string; mode: Mode }[];
  walletCalls: string[];
}

const extensionsPath = "/api/safe-extensions";
const legacyCallCount = (control: Control) =>
  control.calls.filter((entry) => entry.path !== extensionsPath).length;

function deferredGate(path: string, occurrence: number): Gate {
  let started!: () => void;
  let release!: () => void;
  const startedPromise = new Promise<void>((resolveStarted) => (started = resolveStarted));
  const released = new Promise<void>((resolveReleased) => (release = resolveReleased));
  return {
    path,
    occurrence,
    started: startedPromise,
    release,
    async wait() {
      started();
      await released;
    },
  } as Gate & { wait(): Promise<void> };
}

function snapshot(mode: Mode) {
  if (mode === "order-drift")
    return { ...basis, blockNumber: "124", owners: [alice.address, bob.address, carol.address] };
  if (mode === "threshold-drift") return { ...basis, blockNumber: "124", threshold: 1 };
  return basis;
}

async function start(context: BrowserContext, walletAccount: string) {
  const control: Control = {
    mode: "current",
    allowSend: false,
    executed: false,
    counts: {},
    calls: [],
    walletCalls: [],
  };
  await context.exposeFunction("governanceWallet", async (input: unknown) => {
    assert.ok(input && typeof input === "object" && "method" in input);
    const method = String(input.method);
    control.walletCalls.push(method);
    if (method === "eth_requestAccounts" || method === "eth_accounts") return [walletAccount];
    if (method === "eth_chainId") return "0x7a69";
    if (method === "eth_signTypedData_v4") return approvals[0]?.signature;
    if (method === "eth_sendTransaction") {
      if (!control.allowSend) throw new Error("Fixture must refuse before submission");
      control.executed = true;
      return sentHash;
    }
    throw new Error(`Unexpected wallet method: ${method}`);
  });
  await context.addInitScript(
    ({ contactAddress }) => {
      localStorage.setItem(
        "safu.contacts.v1",
        JSON.stringify({
          schemaVersion: "safu.contacts.v1",
          contacts: [{ chainId: 31337, address: contactAddress, name: "Dora" }],
        }),
      );
      Reflect.set(window, "ethereum", {
        on() {},
        removeListener() {},
        request(input: unknown) {
          const bridge: unknown = Reflect.get(window, "governanceWallet");
          if (typeof bridge !== "function") throw new Error("Missing wallet bridge");
          return bridge(input);
        },
      });
    },
    { contactAddress: dora.address },
  );
  await context.route("**/*", async (route) => {
    try {
      const url = new URL(route.request().url());
      if (url.origin !== origin) {
        external.push(url.href);
        return route.abort();
      }
      if (!url.pathname.startsWith("/api/")) return route.continue();
      const path = url.pathname;
      control.counts[path] = (control.counts[path] ?? 0) + 1;
      control.calls.push({ path, mode: control.mode });
      assert.ok(legacyCallCount(control) <= 24, "Scenario legacy API budget");
      assert.ok((control.counts[extensionsPath] ?? 0) <= 3, "Scenario Settings read budget");
      // A held response keeps the state observed when its read started.
      const safeReply =
        path === "/api/safe"
          ? url.searchParams.get("address") === secondSafe
            ? { ...basis, safe: secondSafe, owners: [dora.address], threshold: 1 }
            : (control.safePolicy ??
              (control.executed
                ? { ...basis, blockNumber: "125", nonce: "8", owners: [alice.address, bob.address] }
                : snapshot(control.mode)))
          : undefined;
      const gate = control.gate as (Gate & { wait?(): Promise<void> }) | undefined;
      if (gate?.path === path && gate.occurrence === control.counts[path]) await gate.wait?.();
      if (path === "/api/chains")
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
      if (path === "/api/discovery/chains") return route.fulfill({ json: { chainIds: [] } });
      if (path === extensionsPath) {
        assert.equal(route.request().method(), "GET");
        return route.fulfill({ json: unavailableSafeExtensionsFixture(url) });
      }
      if (path === "/api/safe") return route.fulfill({ json: safeReply });
      if (path === "/api/balance")
        return route.fulfill({
          json: {
            chainId: 31337,
            safe: url.searchParams.get("address") ?? safe,
            blockNumber: "123",
            balance: "0",
          },
        });
      if (path === "/api/safe-import")
        return route.fulfill({ json: unsupportedSafeImportFixture(url) });
      if (path === "/api/token-discovery")
        return route.fulfill({ status: 400, json: unsupportedTokenDiscoveryFixture(url) });
      if (path === "/api/proposal/inspect") {
        const proposal = parseProposal(route.request().postDataJSON());
        assert.deepEqual(proposal, governance.proposal);
        return route.fulfill({
          json: {
            ...snapshot(control.mode),
            contractHash: proposal.safeTxHash,
            nonceMatches: true,
          },
        });
      }
      if (path === "/api/proposal/simulate") {
        const request = browserSimulationRequestSchema.parse(route.request().postDataJSON());
        assert.deepEqual(request.proposal, governance.proposal);
        assert.equal(request.packedSignatures, packed);
        return route.fulfill({
          json: {
            state: {
              ...snapshot(control.mode),
              contractHash: governance.proposal.safeTxHash,
              nonceMatches: true,
            },
            sender: payer.address,
            data: encodeExecuteTransaction(governance.proposal, packed),
            gas: "300000",
            gasPrice: "1",
            blockHash,
            attestation: {
              safe,
              version: "1.5.0",
              variant: "Safe",
              proxyCodeHash: blockHash,
              singleton: dora.address,
              singletonCodeHash: blockHash,
              blockNumber: snapshot(control.mode).blockNumber,
            },
          },
        });
      }
      if (path === "/api/execution") {
        assert.equal(control.executed, true);
        const includedHash = numberToHex(124, { size: 32 });
        return route.fulfill({
          json: {
            chainId: 31337,
            safe,
            transactionHash: sentHash,
            status: "mined",
            transaction: {
              hash: sentHash,
              from: payer.address,
              to: safe,
              value: "0",
              input: encodeExecuteTransaction(governance.proposal, packed),
              gas: "300000",
              gasPrice: "1",
              blockNumber: "124",
              blockHash: includedHash,
            },
            receipt: {
              transactionHash: sentHash,
              status: "success",
              blockNumber: "124",
              blockHash: includedHash,
              logs: [
                {
                  address: safe,
                  data: numberToHex(0, { size: 32 }),
                  topics: [
                    toEventSelector("ExecutionSuccess(bytes32,uint256)"),
                    governance.proposal.safeTxHash,
                  ],
                  removed: false,
                },
              ],
            },
          },
        });
      }
      errors.push(`Unexpected API ${path}`);
      return route.fulfill({
        status: 404,
        json: { error: { code: "not_found", message: "Unexpected fixture request" } },
      });
    } catch (failure) {
      errors.push(failure instanceof Error ? failure.message : "Unknown route failure");
      return route.fulfill({
        status: 500,
        json: { error: { code: "fixture", message: "Controlled fixture failure" } },
      });
    }
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${origin}/safes/31337/${safe}/settings`);
  await page.getByRole("heading", { name: "Settings", level: 1, exact: true }).waitFor();
  await page.waitForLoadState("networkidle");
  assert.equal(control.counts[extensionsPath], 1, "Settings performs one extension read");
  return { page, control };
}

async function selectRemoval(page: Page) {
  const row = page.locator(".owners-list > li").filter({ hasText: carol.address });
  await row.getByRole("button", { name: "Remove", exact: true }).click();
  assert.equal(await page.getByTestId("governance-threshold").inputValue(), "2");
}

async function assertCancelRestoresTriggerFocus(page: Page, trigger: Locator) {
  await trigger.focus();
  await trigger.press("Enter");
  assert.equal(
    await page.locator(".owner-policy-editor h4").evaluate((element) => element.matches(":focus")),
    true,
  );
  await page.keyboard.press("Tab");
  const cancel = page.getByRole("button", { name: "Cancel", exact: true });
  assert.equal(await cancel.evaluate((element) => element.matches(":focus")), true);
  await cancel.press("Enter");
  assert.equal(await page.locator(".owner-policy-editor").count(), 0);
  assert.equal(await trigger.evaluate((element) => element.matches(":focus")), true);
}

async function reviewCurrent(page: Page) {
  await selectRemoval(page);
  await page.getByTestId("review-governance").click();
  await page.getByTestId("transaction-review").waitFor();
  await page.getByTestId("governance-review").waitFor();
}

async function connect(page: Page) {
  await page
    .getByTestId("owner-approval")
    .getByRole("button", { name: "Connect wallet", exact: true })
    .click();
  await page
    .getByTestId("wallet-chooser")
    .getByTestId("wallet-option")
    .filter({ hasText: "Legacy browser wallet" })
    .click();
  await page.waitForFunction(() => !document.querySelector("[data-testid=wallet-chooser]"));
}

async function importApprovals(page: Page) {
  await page.getByTestId("approval-files").setInputFiles({
    name: "approvals.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(approvals)),
  });
  await page.getByTestId("approval-count").filter({ hasText: "2 / 2" }).waitFor();
}

async function recoverChangedPolicy(
  page: Page,
  control: Control,
  scenario: string,
  protectedApprovals?: boolean,
) {
  await page.getByTestId("governance-policy-changed").waitFor();
  assert.equal(
    await page
      .getByText("Owner policy changed; return to Settings and prepare this request again.", {
        exact: true,
      })
      .count(),
    1,
    `${scenario}: the corrective warning is shown once`,
  );
  const before = control.walletCalls.slice();
  assert.equal(await page.getByTestId("approval-message").count(), 0);
  const hash = await page.getByTestId("proposal-hash").textContent();
  await Promise.all(
    ["sign-proposal", "execution-connect-wallet", "simulate-execution", "execute-transaction"].map(
      async (testId) => {
        assert.equal(
          await page.getByTestId(testId).count(),
          0,
          `${scenario}: no obsolete wallet action`,
        );
      },
    ),
  );
  assert.match(
    (await page.getByTestId("approval-count").getAttribute("aria-label")) ?? "",
    /Retained approvals/,
  );
  const recover = page.getByTestId("governance-return-settings");
  assert.equal(await recover.isEnabled(), true, `${scenario}: corrective action is available`);
  await page.screenshot({
    path: resolve(output, `${engineName}-${scenario}-recovery.png`),
    fullPage: true,
  });
  await recover.click();
  const guarded = await page.getByTestId("review-exit-dialog").isVisible();
  if (protectedApprovals !== undefined)
    assert.equal(guarded, protectedApprovals, `${scenario}: undownloaded approvals stay protected`);
  if (guarded) {
    await page.getByTestId("stay-on-review").click();
    assert.equal(await page.getByTestId("proposal-hash").textContent(), hash);
    assert.equal(await recover.evaluate((element) => element === document.activeElement), true);
    const backup = page.getByTestId("export-saved-approvals");
    assert.equal(await backup.isEnabled(), true);
    const reads = legacyCallCount(control);
    if (scenario === "disconnected-collected") {
      await page.evaluate(() => {
        const original = HTMLAnchorElement.prototype.click;
        Reflect.set(window, "governanceOriginalDownloadClick", original);
        HTMLAnchorElement.prototype.click = function () {
          if (this.download.startsWith("safu-saved-approvals-"))
            throw new Error("Controlled backup download refusal");
          return original.call(this);
        };
      });
      try {
        await backup.click();
        await page
          .getByTestId("approval-error")
          .filter({ hasText: "Saved approvals were kept" })
          .waitFor();
        await recover.click();
        await page.getByTestId("review-exit-dialog").waitFor();
        await page.getByTestId("stay-on-review").click();
        assert.equal(await page.getByTestId("proposal-hash").textContent(), hash);
      } finally {
        await page.evaluate(() => {
          const original: unknown = Reflect.get(window, "governanceOriginalDownloadClick");
          if (typeof original !== "function") throw new Error("Missing original download action");
          HTMLAnchorElement.prototype.click = function () {
            original.call(this);
          };
          Reflect.deleteProperty(window, "governanceOriginalDownloadClick");
        });
      }
    }
    const [download] = await Promise.all([page.waitForEvent("download"), backup.click()]);
    const path = await download.path();
    assert.ok(path);
    const handoff = parseProposalApprovalHandoff(JSON.parse(await readFile(path, "utf8")));
    assert.deepEqual(handoff.proposal, governance.proposal);
    assert.deepEqual(
      [...handoff.approvals].sort((a, b) => a.owner.localeCompare(b.owner)),
      [...(protectedApprovals ? approvals : approvals.slice(0, 1))].sort((a, b) =>
        a.owner.localeCompare(b.owner),
      ),
    );
    await assert.rejects(
      verifyProposalApprovalHandoff(handoff.proposal, handoff.approvals, {
        ...basis,
        blockNumber: "124",
        owners: [carol.address, payer.address],
        contractHash: governance.proposal.safeTxHash,
        nonceMatches: true,
      }),
      /owner/i,
      "A retained backup does not grant authority after the owner set changes",
    );
    assert.equal(
      legacyCallCount(control),
      reads,
      "Backup and its refusal perform no account reads",
    );
    assert.equal(await page.getByTestId("approval-error").count(), 0);
    assert.equal(
      await page
        .getByTestId("app-error")
        .filter({ hasText: "Could not download this backup" })
        .count(),
      0,
    );
    await recover.click();
    assert.equal(await page.getByTestId("review-exit-dialog").count(), 0);
  }
  await page.getByRole("heading", { name: "Settings", level: 1, exact: true }).waitFor();
  assert.equal(new URL(page.url()).pathname, `/safes/31337/${safe}/settings`);
  assert.equal(await page.getByTestId("transaction-review").count(), 0);
  assert.deepEqual(control.walletCalls, before, `${scenario}: returning makes no wallet request`);
}

const browser = await engine.launch();
try {
  {
    const context = await browser.newContext({ viewport: { width: 390, height: 900 } });
    try {
      const { page, control } = await start(context, alice.address);
      assert.deepEqual(control.walletCalls, [], "Passive Settings makes no wallet request");
      const passive = legacyCallCount(control);
      const passiveCounts = { ...control.counts };
      const ownerRow = page.locator(".owners-list > li").filter({ hasText: carol.address });
      await assertCancelRestoresTriggerFocus(
        page,
        page.getByRole("button", { name: "Add owner", exact: true }),
      );
      await assertCancelRestoresTriggerFocus(
        page,
        ownerRow.getByRole("button", { name: "Replace", exact: true }),
      );
      await assertCancelRestoresTriggerFocus(
        page,
        ownerRow.getByRole("button", { name: "Remove", exact: true }),
      );
      await assertCancelRestoresTriggerFocus(
        page,
        page.getByRole("button", { name: "Change threshold", exact: true }),
      );
      assert.equal(legacyCallCount(control), passive, "Editor cancellation adds no network reads");
      assert.deepEqual(control.counts, passiveCounts, "Editor cancellation adds no API requests");
      assert.deepEqual(control.walletCalls, [], "Editor cancellation makes no wallet request");
      await page.getByRole("button", { name: "Add owner", exact: true }).click();
      await page.getByTestId("governance-contact-picker").click();
      await page.getByTestId("contact-picker-option").filter({ hasText: "Dora" }).click();
      assert.equal(await page.getByTestId("governance-owner-address").inputValue(), dora.address);
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
      assert.equal(legacyCallCount(control), passive, "Editing and contacts add no network reads");
      assert.deepEqual(control.counts, passiveCounts, "Editing and contacts add no API requests");

      await selectRemoval(page);
      const gate = deferredGate("/api/proposal/inspect", 1);
      control.gate = gate;
      await page.getByTestId("review-governance").click();
      await gate.started;
      control.mode = "order-drift";
      gate.release();
      await page
        .getByTestId("governance-error")
        .filter({ hasText: "Owner policy changed" })
        .waitFor();
      assert.equal(await page.getByTestId("governance-threshold").inputValue(), "2");
      assert.ok((await page.locator(".owner-policy-target").innerText()).includes(carol.address));
      assert.deepEqual(control.walletCalls, [], "Review admission makes no wallet request");

      control.mode = "current";
      delete control.gate;
      await page.getByTestId("review-governance").click();
      await page.getByTestId("governance-review").waitFor();
      assert.match(await page.getByTestId("governance-review").innerText(), /threshold to 2/);
      assert.equal(
        await page.getByTestId("proposal-hash").innerText(),
        governance.proposal.safeTxHash,
      );
      const capture = async (width: number) => {
        await page.setViewportSize({ width, height: 900 });
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          true,
        );
        await page.screenshot({
          path: resolve(output, `${engineName}-governance-review-${width}.png`),
          fullPage: true,
        });
      };
      await capture(320);
      await capture(390);
      await capture(1280);
      await page.getByTestId("edit-transaction").click();
      await page.getByRole("heading", { name: "Settings", level: 1, exact: true }).waitFor();
      assert.equal(control.counts["/api/safe"], 3, "Open plus two explicit preparation refreshes");
      assert.equal(control.counts["/api/proposal/inspect"], 2);
      results.push({ scenario: "settings-admission", calls: legacyCallCount(control) });
    } finally {
      await context.close();
    }
  }

  {
    const context = await browser.newContext({ viewport: { width: 390, height: 900 } });
    try {
      const { page, control } = await start(context, alice.address);
      await reviewCurrent(page);
      await connect(page);
      control.mode = "threshold-drift";
      const before = control.walletCalls.filter((method) => /sign/i.test(method)).length;
      await page.getByTestId("sign-proposal").click();
      await page.getByTestId("governance-policy-changed").waitFor();
      assert.equal(control.walletCalls.filter((method) => /sign/i.test(method)).length, before);
      await recoverChangedPolicy(page, control, "before-sign");
      results.push({ scenario: "before-sign", calls: legacyCallCount(control) });
    } finally {
      await context.close();
    }
  }

  {
    const context = await browser.newContext({ viewport: { width: 390, height: 900 } });
    try {
      const { page, control } = await start(context, alice.address);
      await reviewCurrent(page);
      await connect(page);
      const gate = deferredGate("/api/proposal/inspect", 3);
      control.gate = gate;
      await page.getByTestId("sign-proposal").click();
      await gate.started;
      assert.equal(control.walletCalls.filter((method) => /sign/i.test(method)).length, 1);
      control.mode = "order-drift";
      gate.release();
      await page.getByTestId("governance-policy-changed").waitFor();
      assert.equal(
        await page.getByRole("heading", { name: /Owner signature verified/ }).count(),
        0,
      );
      await recoverChangedPolicy(page, control, "after-sign");
      results.push({ scenario: "after-sign", calls: legacyCallCount(control) });
    } finally {
      await context.close();
    }
  }

  {
    const context = await browser.newContext({ viewport: { width: 390, height: 900 } });
    try {
      const { page, control } = await start(context, payer.address);
      await reviewCurrent(page);
      await importApprovals(page);
      const gate = deferredGate("/api/proposal/simulate", 1);
      control.gate = gate;
      await connect(page);
      await gate.started;
      control.mode = "threshold-drift";
      gate.release();
      await page.getByTestId("governance-policy-changed").waitFor();
      assert.equal(control.walletCalls.includes("eth_sendTransaction"), false);
      await recoverChangedPolicy(page, control, "first-preparation", true);
      results.push({ scenario: "first-preparation", calls: legacyCallCount(control) });
    } finally {
      await context.close();
    }
  }

  {
    const context = await browser.newContext({ viewport: { width: 390, height: 900 } });
    try {
      const { page, control } = await start(context, payer.address);
      await reviewCurrent(page);
      await importApprovals(page);
      await connect(page);
      await page.getByTestId("simulation-summary").waitFor();
      const gate = deferredGate("/api/proposal/simulate", 2);
      control.gate = gate;
      await page.getByTestId("execute-transaction").click();
      await gate.started;
      control.mode = "order-drift";
      gate.release();
      await page.getByTestId("governance-policy-changed").waitFor();
      assert.equal(control.walletCalls.includes("eth_sendTransaction"), false);
      await recoverChangedPolicy(page, control, "second-preparation", true);
      results.push({ scenario: "second-preparation", calls: legacyCallCount(control) });
    } finally {
      await context.close();
    }
  }
  await [false, true].reduce<Promise<void>>(async (previous, collected) => {
    await previous;
    const context = await browser.newContext({ viewport: { width: 390, height: 900 } });
    try {
      const { page, control } = await start(context, payer.address);
      await reviewCurrent(page);
      if (collected) await importApprovals(page);
      assert.deepEqual(control.walletCalls, [], "Disconnected review starts no wallet request");
      control.mode = "order-drift";
      await page.getByRole("button", { name: "Refresh account check", exact: true }).click();
      const scenario = `disconnected-${collected ? "collected" : "unsigned"}`;
      await recoverChangedPolicy(page, control, scenario, collected);
      assert.deepEqual(control.walletCalls, [], "Disconnected recovery never connects a wallet");
      results.push({ scenario, calls: legacyCallCount(control) });
    } finally {
      await context.close();
    }
  }, Promise.resolve());
  {
    const context = await browser.newContext({ viewport: { width: 390, height: 900 } });
    try {
      const { page, control } = await start(context, payer.address);
      await reviewCurrent(page);
      await importApprovals(page);
      await connect(page);
      await page.getByTestId("simulation-summary").waitFor();
      control.allowSend = true;
      await page.getByTestId("execute-transaction").click();
      await page.getByTestId("submission-hash").waitFor();
      assert.equal(await page.getByTestId("submission-hash").inputValue(), sentHash);
      await page
        .locator(".submission-message")
        .filter({ hasText: "Fresh policy observed at block 125: threshold 2 of 2." })
        .waitFor();
      assert.equal(control.counts["/api/execution"], 1);
      assert.equal(control.counts["/api/safe"], 4, "Includes one post-success policy readback");
      assert.equal(
        control.walletCalls.filter((method) => method === "eth_sendTransaction").length,
        1,
      );
      results.push({ scenario: "success-readback", calls: legacyCallCount(control) });
    } finally {
      await context.close();
    }
  }
  const checkReadbackNavigation = async (returnToOriginal: boolean) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    try {
      const { page, control } = await start(context, payer.address);
      await reviewCurrent(page);
      await importApprovals(page);
      await connect(page);
      await page.getByTestId("simulation-summary").waitFor();
      control.allowSend = true;
      await page.getByTestId("execute-transaction").click();
      await page
        .locator(".submission-message")
        .filter({ hasText: "Fresh policy observed at block 125" })
        .waitFor();
      const gate = deferredGate("/api/safe", (control.counts["/api/safe"] ?? 0) + 1);
      control.gate = gate;
      await page.getByTestId("check-submission").click();
      await gate.started;
      await page.evaluate((targetAddress) => {
        history.pushState({}, "", `/safes/31337/${targetAddress}/settings`);
        window.dispatchEvent(new PopStateEvent("popstate"));
      }, secondSafe);
      if (await page.getByTestId("leave-review").isVisible())
        await page.getByTestId("leave-review").click();
      await page.getByRole("heading", { name: "Settings", level: 1, exact: true }).waitFor();
      const owners = page.getByTestId("safe-governance");
      await owners.filter({ hasText: dora.address }).waitFor();
      if (returnToOriginal) {
        control.safePolicy = {
          ...basis,
          blockNumber: "126",
          nonce: "8",
          owners: [dora.address],
          threshold: 1,
        };
        await page.evaluate((targetAddress) => {
          history.pushState({}, "", `/safes/31337/${targetAddress}/settings`);
          window.dispatchEvent(new PopStateEvent("popstate"));
        }, safe);
        await page.waitForURL(`${origin}/safes/31337/${safe}/settings`);
        await page.getByRole("heading", { name: "Settings", level: 1, exact: true }).waitFor();
        await owners.filter({ hasText: dora.address }).waitFor();
        await page.getByText(/Owners, threshold and nonce checked at block 126\./).waitFor();
      }
      const before = { path: new URL(page.url()).pathname, owners: await owners.innerText() };
      assert.ok(before.owners.includes("Threshold 1 of 1"));
      gate.release();
      await page.waitForFunction(
        () =>
          document.querySelector("[data-testid=check-submission]")?.getAttribute("disabled") ===
          null,
      );
      assert.equal(new URL(page.url()).pathname, before.path);
      assert.equal(
        await owners.innerText(),
        before.owners,
        "Late readback must preserve the current account generation",
      );
      assert.equal(await page.getByTestId("submission-hash").inputValue(), sentHash);
      assert.match(
        await page.getByTestId("submission-status").innerText(),
        /Safe execution verified/,
      );
      assert.equal(
        control.walletCalls.filter((method) => method === "eth_sendTransaction").length,
        1,
      );
      assert.equal(
        control.counts[extensionsPath],
        returnToOriginal ? 3 : 2,
        "Each visited Settings account performs one extension read",
      );
      results.push({
        scenario: returnToOriginal
          ? "readback-after-account-reopen"
          : "readback-after-account-navigation",
        calls: legacyCallCount(control),
      });
    } finally {
      await context.close();
    }
  };
  await checkReadbackNavigation(true);
  await checkReadbackNavigation(false);
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  const report = { engine: engineName, results, errors, external };
  await writeFile(resolve(output, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report));
} finally {
  await browser.close();
  await new Promise<void>((done, reject) =>
    server.close((error) => (error ? reject(error) : done())),
  );
}
