import type { Page } from "playwright";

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
  action: "create-native-batch" | "interact-with-contract" | "import-proposal-action",
) {
  await page.getByTestId("new-transaction").click();
  const dialog = page.getByTestId("new-transaction-dialog");
  await dialog.waitFor();
  await dialog.getByTestId(action).click();
  await dialog.waitFor({ state: "hidden" });
}

/** Open secondary storage controls through their visible disclosure. */
export async function openActivityStorage(page: Page) {
  const details = page.locator(".safe-activity-retention");
  if ((await details.getAttribute("open")) === null) await details.locator("summary").click();
}
