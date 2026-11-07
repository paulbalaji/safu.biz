import assert from "node:assert/strict";
import type { Locator, Page } from "playwright";

export async function assertTextFieldSelection(
  page: Page,
  field: Locator,
  neighbor: Locator,
  value: string,
  { reverse = false, settle }: { reverse?: boolean; settle?: () => Promise<void> } = {},
) {
  const browser = page.context().browser();
  assert.ok(browser);
  const prefix =
    browser.browserType().name() === "webkit" && process.platform === "darwin" ? "Alt+" : "";
  await neighbor.focus();
  await page.keyboard.press(`${prefix}${reverse ? "Shift+" : ""}Tab`);
  if (settle) await settle();
  else
    await page.evaluate(
      () =>
        new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        ),
    );
  const selection = await field.evaluate((node) => {
    if (!(node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement))
      throw new Error("Expected a text field");
    return {
      focused: node === document.activeElement,
      readOnly: node.readOnly,
      value: node.value,
      start: node.selectionStart,
      end: node.selectionEnd,
    };
  });
  assert.deepEqual(selection, {
    focused: true,
    readOnly: true,
    value,
    start: 0,
    end: value.length,
  });
  const exposure = await field.evaluate((node) => {
    const bounds = node.getBoundingClientRect();
    const document = node.ownerDocument;
    const viewport = document.documentElement;
    return {
      top: bounds.top,
      bottom: bounds.bottom,
      left: bounds.left,
      right: bounds.right,
      width: viewport.clientWidth,
      height: viewport.clientHeight,
      exposed: [bounds.top + 2, bounds.bottom - 2].every((y) => {
        const hit = document.elementFromPoint((bounds.left + bounds.right) / 2, y);
        return hit !== null && (hit === node || node.contains(hit));
      }),
    };
  });
  const subpixelTolerance = 0.5;
  assert.ok(
    exposure.top >= -subpixelTolerance &&
      exposure.bottom <= exposure.height + subpixelTolerance &&
      exposure.left >= -subpixelTolerance &&
      exposure.right <= exposure.width + subpixelTolerance &&
      exposure.exposed,
    `Focused text field remains exposed: ${JSON.stringify(exposure)}`,
  );
}

async function revealDisclosure(disclosure: Locator) {
  await disclosure.waitFor();
  if ((await disclosure.getAttribute("open")) === null)
    await disclosure.locator(":scope > summary").click();
}

/** Inspect optional raw balances and read provenance inside one expanded asset row. */
export async function openOnchainDetails(asset: Locator) {
  await revealDisclosure(asset.locator(".asset-onchain-details"));
}

/** Inspect signed bytes through Review's visible secondary disclosure. */
export async function revealExactTransactionFields(page: Page) {
  await revealDisclosure(page.getByTestId("transaction-data-disclosure"));
  await page.getByTestId("review-data").waitFor();
}

/** Inspect the frozen token precision and provenance through its disclosure. */
export async function revealTokenReviewDetails(page: Page) {
  await revealDisclosure(page.getByTestId("token-review-details"));
  await page.getByTestId("token-review-units").waitFor();
}

/** Reveal the options belonging to one explicit manual decode control. */
export async function revealDecodingOptions(control: Locator) {
  await revealDisclosure(
    control.locator(
      "xpath=ancestor::details[@data-testid='function-decode-options' or @data-testid='abi-decode-options' or @data-testid='review-decoding-details'][1]",
    ),
  );
  await control.waitFor();
}

/** Follow the visible account navigation; never acknowledge a review-exit guard. */
export async function openAccountSection(
  page: Page,
  section: "overview" | "assets" | "transactions" | "settings",
) {
  const button = page.getByTestId(`account-${section}-nav`);
  if ((await button.getAttribute("aria-current")) !== "page") await button.click();
  await page.waitForFunction(
    (id) =>
      document.querySelector(`[data-testid="${id}"]`)?.getAttribute("aria-current") === "page",
    `account-${section}-nav`,
  );
}

export async function openActivityCategory(page: Page, kind: "pending" | "history" = "pending") {
  await openAccountSection(page, "transactions");
  const back = page.locator(".transaction-back");
  if (await back.isVisible()) await back.click();
  const tab = page.getByTestId(`activity-tab-${kind}`);
  if ((await tab.getAttribute("aria-selected")) !== "true") await tab.click();
  await page.getByTestId(`safe-activity-${kind}`).waitFor();
}

/** Select one explicit action from the actual native New transaction dialog. */
export async function openTransactionAction(
  page: Page,
  action:
    | "create-native-batch"
    | "interact-with-contract"
    | "import-proposal-action"
    | "import-safe-json",
) {
  await page.getByTestId("new-transaction").click();
  const dialog = page.getByTestId("new-transaction-dialog");
  await dialog.waitFor();
  await dialog.getByTestId(action).click();
  await dialog.waitFor({ state: "hidden" });
}

/** Open secondary storage controls through their visible disclosure. */
export async function openActivityStorage(page: Page) {
  const trigger = page.getByTestId("toggle-activity-source");
  const panel = page.getByTestId("activity-source-panel");
  assert.equal(await trigger.getAttribute("aria-controls"), await panel.getAttribute("id"));
  if ((await trigger.getAttribute("aria-expanded")) === "false") await trigger.click();
  await panel.waitFor();
  assert.equal(await trigger.getAttribute("aria-expanded"), "true");
}
