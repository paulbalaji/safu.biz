import assert from "node:assert/strict";
import type { Locator, Page } from "playwright";

export async function activityHeader(row: Locator) {
  return row.evaluate((card) => {
    const origin = card.getBoundingClientRect();
    return [
      ".safe-activity-transaction",
      ".safe-activity-summary-toggle",
      ".safe-activity-kind",
      ".safe-activity-details-toggle",
      ".safe-activity-nonce",
      ".safe-activity-target",
      ".safe-activity-value",
      ".safe-activity-row-meta",
    ]
      .map((selector, index) => {
        const node = card.querySelector(selector);
        if (!(node instanceof HTMLElement)) {
          if (index < 4) throw new Error(`Missing header ${selector}`);
          return null;
        }
        const rect = node.getBoundingClientRect(),
          style = getComputedStyle(node);
        if (index >= 4 && (!node.getClientRects().length || style.visibility === "hidden"))
          return null;
        return {
          selector,
          top: rect.top - origin.top,
          left: rect.left - origin.left,
          width: rect.width,
          height: rect.height,
          decoration: style.textDecorationLine,
          focused: node === document.activeElement,
          focusVisible: node.matches(":focus-visible"),
          outline: style.outlineWidth,
          offset: style.outlineOffset,
        };
      })
      .filter((part) => part !== null);
  });
}
type Header = Awaited<ReturnType<typeof activityHeader>>;
export function stableActivityHeader(before: Header, after: Header) {
  assert.deepEqual(
    after.map((item) => item.selector),
    before.map((item) => item.selector),
  );
  for (const [index, item] of after.entries()) {
    const original = before[index];
    assert.ok(original);
    for (const dimension of ["top", "left", "width", "height"] as const)
      assert.ok(
        Math.abs(item[dimension] - original[dimension]) <= 0.5,
        `Card-relative header ${dimension} changed: ${JSON.stringify({ original, item })}`,
      );
    if (
      item.selector === ".safe-activity-kind" ||
      item.selector === ".safe-activity-summary-toggle"
    )
      assert.equal(
        item.decoration.includes("underline"),
        false,
        "Disclosure title is not a link underline",
      );
    if (item.selector.endsWith("toggle")) assert.ok(item.width >= 44 && item.height >= 44);
  }
}
export async function checkActivityHeader(
  page: Page,
  row: Locator,
  records: unknown[],
  label: string,
  openImage?: string,
) {
  const summary = row.getByTestId("toggle-activity-summary"),
    chevron = row.getByTestId("toggle-activity-details");
  const states: { phase: string; header: Header }[] = [];
  async function observe(phase: string) {
    await page.evaluate(
      () =>
        new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        ),
    );
    const header = await activityHeader(row);
    states.push({ phase, header });
    return header;
  }
  await page.mouse.move(0, 0);
  const before = await observe("closed");
  await summary.hover();
  await observe("summary-hover");
  await summary.click();
  await observe("mouse-title-open");
  assert.equal(await row.getAttribute("data-expanded"), "true");
  if (openImage) await page.screenshot({ path: openImage, fullPage: true });
  await summary.click();
  await observe("mouse-title-closed");
  assert.equal(await row.getAttribute("data-expanded"), "false");
  await chevron.click();
  await observe("mouse-chevron-open");
  assert.equal(await row.getAttribute("data-expanded"), "true");
  await chevron.click();
  await observe("mouse-chevron-closed");
  assert.equal(await row.getAttribute("data-expanded"), "false");
  await row.locator(".safe-activity-nonce").focus();
  const tab =
    process.platform === "darwin" && page.context().browser()?.browserType().name() === "webkit"
      ? "Alt+Tab"
      : "Tab";
  await page.keyboard.press(tab);
  assert.equal(
    await summary.evaluate(
      (node) => node === document.activeElement && node.matches(":focus-visible"),
    ),
    true,
  );
  await observe("title-focus");
  await page.keyboard.press("Enter");
  await observe("title-open");
  assert.equal(await row.getAttribute("data-expanded"), "true");

  await page.keyboard.press("Enter");
  await observe("title-closed");
  assert.equal(await row.getAttribute("data-expanded"), "false");
  await Array.from({ length: 8 }).reduce<Promise<void>>(async (previous) => {
    await previous;
    if (!(await chevron.evaluate((node) => node === document.activeElement)))
      await page.keyboard.press(tab);
  }, Promise.resolve());
  assert.equal(
    await chevron.evaluate(
      (node) => node === document.activeElement && node.matches(":focus-visible"),
    ),
    true,
  );
  await observe("chevron-focus");
  await page.keyboard.press("Enter");
  await observe("chevron-open");
  assert.equal(await row.getAttribute("data-expanded"), "true");
  await page.keyboard.press("Enter");
  await observe("chevron-closed");
  assert.equal(await row.getAttribute("data-expanded"), "false");
  records.push({ label, headerStates: states });
  states.forEach(({ header }) => stableActivityHeader(before, header));
  for (const { phase, header } of states.filter((state) => state.phase.endsWith("focus"))) {
    const focused = header.find((item) => item.focused);
    assert.ok(focused?.focusVisible, phase);
    assert.equal(focused.outline, "2px");
    assert.equal(focused.offset, "2px");
  }
}
