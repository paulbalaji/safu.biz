import assert from "node:assert/strict";
import { resolve } from "node:path";
import type { Locator, Page } from "playwright";

export async function checkHistoryFilterKeyboard({
  page,
  rows,
  exportButton,
  output,
  width,
  theme,
  scenario,
  measurements,
  frames,
}: {
  page: Page;
  rows: Locator;
  exportButton: Locator;
  output: string;
  width: number;
  theme: string;
  scenario: { name: string };
  measurements: unknown[];
  frames(page: Page): Promise<void>;
}) {
  const filter = page.getByTestId("toggle-history-filter");
  await filter.click();
  const filterPanel = page.getByTestId("history-filter");
  const namedFilter = page.getByRole("button", { name: "Filter", exact: true });
  assert.equal(await namedFilter.count(), 1, "Filter uniquely names the History opener");
  assert.equal(await namedFilter.getAttribute("data-testid"), "toggle-history-filter");
  assert.equal(await namedFilter.getAttribute("type"), "button");
  assert.equal(await filterPanel.getByRole("button", { name: "Filter", exact: true }).count(), 0);
  const apply = filterPanel.getByRole("button", { name: "Apply", exact: true });
  assert.equal(await apply.count(), 1, "The owned History panel has one Apply submit action");
  assert.equal(
    await apply.evaluate(
      (button) =>
        button instanceof HTMLButtonElement &&
        button.type === "submit" &&
        button.form === button.closest('[data-testid="history-filter"]'),
    ),
    true,
    "Apply is a native submit button owned by the exact History form",
  );
  assert.equal(
    await filterPanel.evaluate(
      (form) =>
        form instanceof HTMLFormElement &&
        Array.from(form.elements).filter(
          (element) => element instanceof HTMLButtonElement && element.type === "submit",
        ).length === 1,
    ),
    true,
    "No second or foreign submit action is hidden behind the Apply label",
  );
  await filterPanel.getByRole("button", { name: "Received", exact: true }).click();
  assert.equal(await filter.getAttribute("aria-pressed"), "true");
  assert.equal(await exportButton.isVisible(), true);
  const clearFilter = filterPanel.getByRole("button", { name: "Clear", exact: true });
  const clearTarget = await clearFilter.boundingBox();
  assert.ok(clearTarget);
  measurements.push({ scenario: scenario.name, theme, clearTarget });
  assert.ok(
    clearTarget.width >= 44 && clearTarget.height >= 44,
    "Clear retains a 44 px target in both dimensions",
  );
  await filter.focus();
  await frames(page);
  await page.screenshot({
    path: resolve(output, `mixed-history-${width}-${theme}-filter-active.png`),
    fullPage: false,
  });
  const search = filterPanel.getByRole("searchbox", {
    name: "Search observed History",
    exact: true,
  });
  const trigger = await filter.elementHandle();
  assert.ok(trigger);
  const beforeRecovery = await page.evaluate(() => ({
    url: location.href,
    local: Object.entries(localStorage).sort(),
    session: Object.entries(sessionStorage).sort(),
  }));
  const receivedRows = page
    .getByTestId("safe-activity-history")
    .getByTestId("incoming-transfer-row");
  async function receivedIdentity() {
    assert.equal(
      await receivedRows.count(),
      1,
      "The controlled Received fixture has exactly one row",
    );
    const links = receivedRows.getByTestId("open-incoming-transfer");
    assert.equal(await links.count(), 1, "The actual Received row owns one canonical link");
    const identity = await links.evaluateAll((elements) =>
      elements.map((element) => ({
        key: element.getAttribute("data-incoming-key"),
        href: element.getAttribute("href"),
      })),
    );
    assert.equal(identity.length, 1);
    const entry = identity[0];
    assert.ok(entry);
    assert.ok(entry.key, "The actual incoming key is non-null and nonempty");
    assert.ok(entry.href, "The actual incoming href is non-null and nonempty");
    assert.equal(entry.key, entry.href, "Received uses the same canonical identity and href");
    return identity;
  }
  const selectedRows = await receivedIdentity();
  try {
    await search.fill("Unsubmitted History draft");
    await search.evaluate((input) => {
      input.addEventListener("keydown", (event) => event.preventDefault(), { once: true });
    });
    await search.press("Escape");
    assert.equal(
      await filter.getAttribute("aria-expanded"),
      "true",
      "A child-consumed Escape stays local",
    );
    assert.equal(await search.inputValue(), "Unsubmitted History draft");
    assert.equal(await search.evaluate((input) => input === document.activeElement), true);
    await search.press("ArrowLeft");
    assert.equal(await filter.getAttribute("aria-expanded"), "true", "Other keys do not dismiss");
    await exportButton.focus();
    await exportButton.press("Escape");
    assert.equal(
      await filter.getAttribute("aria-expanded"),
      "true",
      "Outside Escape does not dismiss",
    );
    assert.equal(await exportButton.evaluate((button) => button === document.activeElement), true);
    await search.press("Escape");
    assert.equal(await filterPanel.count(), 0, "Owned native Escape dismisses the form");
    assert.equal(await filter.getAttribute("aria-expanded"), "false");
    assert.equal(
      await filter.evaluate(
        (button, original) => button === original && button === document.activeElement,
        trigger,
      ),
      true,
      "The exact retained trigger receives focus",
    );
    assert.equal(
      await filter.getAttribute("aria-pressed"),
      "true",
      "Dismissal keeps Received applied",
    );
    assert.deepEqual(
      await receivedIdentity(),
      selectedRows,
      "Owned input Escape preserves the actual Received identity",
    );
    await filter.press("Enter");
    assert.equal(
      await search.inputValue(),
      "Unsubmitted History draft",
      "Reopening retains the draft",
    );
    assert.equal(
      await filterPanel
        .getByRole("button", { name: "Received", exact: true })
        .getAttribute("aria-pressed"),
      "true",
    );
    await clearFilter.press("Escape");
    assert.equal(
      await filterPanel.count(),
      0,
      "Escape on an owned button dismisses without activating it",
    );
    assert.equal(
      await filter.evaluate(
        (button, original) => button === original && button === document.activeElement,
        trigger,
      ),
      true,
    );
    assert.equal(await filter.getAttribute("aria-pressed"), "true", "Escape never activates Clear");
    assert.deepEqual(
      await receivedIdentity(),
      selectedRows,
      "Owned Clear Escape preserves the actual Received identity",
    );
    await filter.press("Enter");
    assert.equal(await search.inputValue(), "Unsubmitted History draft");
    assert.deepEqual(
      await page.evaluate(() => ({
        url: location.href,
        local: Object.entries(localStorage).sort(),
        session: Object.entries(sessionStorage).sort(),
      })),
      beforeRecovery,
      "Keyboard recovery does not navigate or mutate storage",
    );
    await search.fill("");
  } finally {
    await trigger.dispose();
  }
  await clearFilter.click();
  await filter.click();
  assert.equal(await filter.getAttribute("aria-expanded"), "false");
  assert.equal(await filter.getAttribute("aria-pressed"), "false");
  assert.equal(await rows.count(), 4);
}
