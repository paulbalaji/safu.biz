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
        const glyphsHiddenByClipping =
          rect.width <= 1 && rect.height <= 1 && style.clipPath !== "none";
        if (index >= 4 && (!node.getClientRects().length || style.visibility === "hidden"))
          return null;
        // Descriptive DOM text ranges: clipping context is retained, not treated
        // as a pixel-perfect account of ellipses or clipped glyph painting.
        const glyphs: {
          text: string;
          utf16Length: number;
          textClipped: boolean;
          ranges: { top: number; left: number; width: number; height: number }[];
          rangeCount: number;
          font: {
            family: string;
            size: string;
            weight: string;
            lineHeight: string;
            letterSpacing: string;
            numerals: string;
          };
          clipping: {
            overflowX: string;
            overflowY: string;
            textOverflow: string;
            clipPath: string;
            whiteSpace: string;
          };
        }[] = [];
        let textNodesVisited = 0,
          glyphCaptureTruncated = false;
        if ((index === 2 || index >= 4) && !glyphsHiddenByClipping) {
          const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
          let text = walker.nextNode();
          while (text && textNodesVisited < 32) {
            textNodesVisited += 1;
            const parent = text.parentElement;
            if (
              parent instanceof HTMLElement &&
              (text.textContent ?? "").trim() &&
              !parent.closest(".sr-only")
            ) {
              const paint = getComputedStyle(parent),
                parentBox = parent.getBoundingClientRect();
              if (
                paint.display !== "none" &&
                !["hidden", "collapse"].includes(paint.visibility) &&
                Number(paint.opacity) > 0 &&
                !(parentBox.width <= 1 && parentBox.height <= 1 && paint.clipPath !== "none")
              ) {
                const range = document.createRange();
                range.selectNodeContents(text);
                const ranges = [...range.getClientRects()].filter(
                  (part) => part.width > 0 && part.height > 0,
                );
                if (ranges.length)
                  glyphs.push({
                    text: (text.textContent ?? "").slice(0, 256),
                    utf16Length: (text.textContent ?? "").length,
                    textClipped: (text.textContent ?? "").length > 256,
                    ranges: ranges.slice(0, 8).map((part) => ({
                      top: part.top - origin.top,
                      left: part.left - origin.left,
                      width: part.width,
                      height: part.height,
                    })),
                    rangeCount: ranges.length,
                    font: {
                      family: paint.fontFamily,
                      size: paint.fontSize,
                      weight: paint.fontWeight,
                      lineHeight: paint.lineHeight,
                      letterSpacing: paint.letterSpacing,
                      numerals: paint.fontVariantNumeric,
                    },
                    clipping: {
                      overflowX: paint.overflowX,
                      overflowY: paint.overflowY,
                      textOverflow: paint.textOverflow,
                      clipPath: paint.clipPath,
                      whiteSpace: paint.whiteSpace,
                    },
                  });
              }
            }
            text = walker.nextNode();
          }
          glyphCaptureTruncated = text !== null;
        }
        return {
          selector,
          glyphs,
          glyphCaptureTruncated,
          glyphsHiddenByClipping,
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
  assert.ok(
    before
      .find((part) => part.selector === ".safe-activity-nonce")
      ?.glyphs.some((glyph) => glyph.ranges.length),
    "The visible nonce text is measured",
  );
  assert.ok(
    before.some(
      (part) =>
        [".safe-activity-kind", ".safe-activity-value"].includes(part.selector) &&
        part.width > 1 &&
        part.height > 1 &&
        part.glyphs.some((glyph) => glyph.ranges.length),
    ),
    "The visible transaction label or leading amount is measured",
  );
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
    assert.equal(original.glyphCaptureTruncated, false, "Closed glyph capture is complete");
    assert.equal(item.glyphCaptureTruncated, false, "Transition glyph capture is complete");
    assert.equal(
      item.glyphsHiddenByClipping,
      original.glyphsHiddenByClipping,
      "Disclosure preserves the visible and accessibility-only header parts",
    );
    for (const glyph of [...original.glyphs, ...item.glyphs]) {
      assert.equal(glyph.textClipped, false, "Measured fixture text is complete");
      assert.ok(glyph.ranges.length > 0, "Measured text has a visible range");
      assert.equal(glyph.rangeCount, glyph.ranges.length, "Measured ranges are complete");
    }
    assert.deepEqual(
      item.glyphs,
      original.glyphs,
      `Header text ranges and typography stay fixed through disclosure: ${item.selector}`,
    );
  }
}
async function activityNativeAmountTypography(row: Locator) {
  const value = await row.evaluate((card) => {
    if (
      card.getAttribute("data-expanded") !== "true" ||
      card.querySelector(".safe-activity-kind")?.textContent?.trim() !== "Send"
    )
      return null;
    const amount = card.querySelector(".activity-explanation .explanation-heading-amount"),
      quantity = amount?.querySelector(".explanation-heading-quantity"),
      unit = amount?.querySelector(".explanation-heading-unit");
    if (!amount || !quantity || !unit) throw new Error("Open native transfer lacks its amount");
    return {
      quantity: quantity.textContent,
      unit: unit.textContent,
      fonts: [amount, quantity, unit].map((node) => {
        const style = getComputedStyle(node);
        return {
          family: style.fontFamily,
          size: style.fontSize,
          weight: style.fontWeight,
          lineHeight: style.lineHeight,
          numerals: style.fontVariantNumeric,
        };
      }),
    };
  });
  if (value) {
    assert.equal(value.fonts.length, 3);
    const [amountFont, quantityFont, unitFont] = value.fonts;
    assert.ok(amountFont && quantityFont && unitFont);
    assert.ok(
      value.quantity?.trim() && value.unit?.trim(),
      "Exact native amount and unit remain readable",
    );
    assert.deepEqual(quantityFont, unitFont, "Amount and currency use the same readable font");
    assert.deepEqual(quantityFont, amountFont, "Quantity inherits its native amount typography");
    return { quantity: value.quantity, unit: value.unit, amountFont, quantityFont, unitFont };
  }
  return null;
}
async function activityQueueActionPlacement(row: Locator) {
  const placement = await row.evaluate((card) => {
    if (
      card.getAttribute("data-kind") !== "pending" ||
      card.getAttribute("data-expanded") !== "true"
    )
      return null;
    const audits = card.querySelectorAll(
      ".safe-activity-expanded .transaction-approval-candidates",
    );
    if (audits.length !== 1) throw new Error("Open Queue row must own one audit section");
    const audit = audits[0];
    if (!audit) throw new Error("Missing Queue audit section");
    const groups = audit.querySelectorAll(":scope > .safe-activity-row-actions");
    const timelines = audit.querySelectorAll(':scope > [data-testid="transaction-timeline"]');
    const notes = audit.querySelectorAll(":scope > .transaction-candidate-note");
    if (groups.length !== 1 || timelines.length !== 1 || notes.length !== 1)
      throw new Error("Queue action group, passive timeline and provenance must remain unique");
    const group = groups[0],
      timeline = timelines[0],
      note = notes[0];
    if (
      !(group instanceof HTMLElement) ||
      !(timeline instanceof HTMLElement) ||
      !(note instanceof HTMLElement)
    )
      throw new Error("Missing actual Queue action/audit/provenance elements");
    const reviews = group.querySelectorAll('[data-testid="open-imported-proposal"]');
    const review = reviews[0];
    if (reviews.length !== 1 || !(review instanceof HTMLButtonElement))
      throw new Error("Queue action group must own one native Review button");
    const headings = timeline.querySelectorAll("h2");
    if (headings.length !== 1 || headings[0]?.textContent?.trim() !== "Audit log")
      throw new Error("The passive Audit log must remain visible and named");
    const groupRect = group.getBoundingClientRect(),
      timelineRect = timeline.getBoundingClientRect();
    const noteRect = note.getBoundingClientRect(),
      reviewRect = review.getBoundingClientRect();
    const feedbacks = group.querySelectorAll(
      '[data-testid="activity-review-error"],[data-testid="activity-review-pending"]',
    );
    if (feedbacks.length > 1) throw new Error("The Queue row cannot duplicate its active feedback");
    const feedback = feedbacks[0];
    const feedbackRect = feedback?.getBoundingClientRect();
    return {
      hash: card.getAttribute("data-proposal-hash"),
      rendered: [group, timeline, note, review].every((node) => {
        const bounds = node.getBoundingClientRect(),
          style = getComputedStyle(node);
        return (
          node.isConnected &&
          node.getClientRects().length > 0 &&
          bounds.width > 0 &&
          bounds.height > 0 &&
          style.display !== "none" &&
          !["hidden", "collapse"].includes(style.visibility) &&
          Number(style.opacity) > 0
        );
      }),
      groupRole: group.getAttribute("role"),
      groupName: group.getAttribute("aria-label"),
      sourceNote: note.innerText.trim(),
      noteBeforeActions: Boolean(
        note.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING,
      ),
      actionsBeforeAudit: Boolean(
        group.compareDocumentPosition(timeline) & Node.DOCUMENT_POSITION_FOLLOWING,
      ),
      noteBottom: noteRect.bottom,
      groupTop: groupRect.top,
      groupBottom: groupRect.bottom,
      auditTop: timelineRect.top,
      groupSize: [groupRect.width, groupRect.height],
      auditSize: [timelineRect.width, timelineRect.height],
      review: {
        text: review.textContent?.trim(),
        disabled: review.disabled,
        tabIndex: review.tabIndex,
        width: reviewRect.width,
        height: reviewRect.height,
      },
      eventCount: timeline.querySelectorAll('[data-testid="timeline-event"]').length,
      positiveTabStops: [
        ...audit.querySelectorAll("button,a[href],input,select,textarea,summary,[tabindex]"),
      ].filter((node) => node instanceof HTMLElement && node.tabIndex > 0).length,
      feedback: feedback
        ? {
            type: feedback.getAttribute("data-testid"),
            role: feedback.getAttribute("role"),
            text: feedback.textContent?.trim(),
            top: feedbackRect?.top,
            bottom: feedbackRect?.bottom,
            width: feedbackRect?.width,
            height: feedbackRect?.height,
            visible:
              feedback instanceof HTMLElement &&
              feedback.getClientRects().length > 0 &&
              !["hidden", "collapse"].includes(getComputedStyle(feedback).visibility) &&
              Number(getComputedStyle(feedback).opacity) > 0,
          }
        : null,
    };
  });
  if (!placement) return null;
  assert.match(placement.hash ?? "", /^0x[0-9a-f]{64}$/);
  assert.equal(placement.rendered, true, "Action, context and Audit log remain rendered");
  assert.equal(placement.groupRole, "group");
  assert.equal(placement.groupName, "Transaction actions");
  assert.equal(placement.review.text, "Review");
  assert.equal(placement.review.disabled, false);
  assert.equal(placement.review.tabIndex, 0, "The native Review action remains keyboard eligible");
  assert.ok(placement.review.width >= 44 && placement.review.height >= 44);
  assert.ok(
    placement.groupSize.every((size) => size > 0) && placement.auditSize.every((size) => size > 0),
  );
  assert.ok(placement.eventCount >= 1, "Moving actions retains meaningful passive audit events");
  assert.match(placement.sourceNote, /Source-reported.*unverified/);
  assert.equal(placement.noteBeforeActions, true, "Unverified context precedes the user action");
  assert.equal(
    placement.actionsBeforeAudit,
    true,
    "The user action precedes passive audit history",
  );
  assert.ok(placement.noteBottom <= placement.groupTop + 0.5);
  assert.ok(
    placement.groupBottom <= placement.auditTop + 0.5,
    "Actions occupy the rail before Audit log in the rendered layout",
  );
  assert.equal(
    placement.positiveTabStops,
    0,
    "Positive tabindex must not contradict the native DOM order",
  );
  if (placement.feedback) {
    assert.ok(
      placement.feedback.text &&
        placement.feedback.top !== undefined &&
        placement.feedback.bottom !== undefined,
    );
    assert.ok(
      placement.feedback.visible &&
        (placement.feedback.width ?? 0) > 0 &&
        (placement.feedback.height ?? 0) > 0,
      "Current feedback remains visible after expanding",
    );
    assert.ok(
      placement.feedback.top >= placement.groupTop - 0.5 &&
        placement.feedback.bottom <= placement.groupBottom + 0.5,
    );
    assert.ok(
      placement.feedback.bottom <= placement.auditTop + 0.5,
      "Current row feedback precedes Audit log",
    );
  }
  return placement;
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
  const states: {
    phase: string;
    header: Header;
    nativeAmountTypography: Awaited<ReturnType<typeof activityNativeAmountTypography>>;
    queueActionPlacement: Awaited<ReturnType<typeof activityQueueActionPlacement>>;
  }[] = [];
  async function observe(phase: string) {
    await page.evaluate(
      () =>
        new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        ),
    );
    const header = await activityHeader(row);
    const nativeAmountTypography = await activityNativeAmountTypography(row);
    const queueActionPlacement = await activityQueueActionPlacement(row);
    states.push({ phase, header, nativeAmountTypography, queueActionPlacement });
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
  if (
    ["matched-scan-1164", "matched-scan-1280", "matched-scan-390", "matched-scan-320"].includes(
      label,
    )
  ) {
    const opened = states.filter(({ phase }) => phase.endsWith("-open"));
    assert.equal(opened.length, 4, "Known native transfer has all four open observations");
    assert.deepEqual(
      opened.map(({ phase }) => phase),
      ["mouse-title-open", "mouse-chevron-open", "title-open", "chevron-open"],
    );
    assert.ok(
      opened.every(({ nativeAmountTypography }) => Boolean(nativeAmountTypography)),
      "Known native fixture cannot skip amount typography through a changed title",
    );
  }
  if (
    [
      "matched-scan-1164",
      "matched-scan-1280",
      "matched-scan-390",
      "matched-scan-320",
      "row-feedback-320",
      "row-feedback-390",
      "row-feedback-1280",
    ].includes(label)
  ) {
    const opened = states.filter(({ phase }) => phase.endsWith("-open"));
    assert.equal(opened.length, 4, "Known Queue states retain all four expanded observations");
    assert.ok(
      opened.every(({ queueActionPlacement }) => queueActionPlacement !== null),
      "Known Queue fixtures cannot skip action placement through a changed kind or expansion",
    );
    if (label.startsWith("row-feedback-"))
      assert.ok(
        opened.every(
          ({ queueActionPlacement }) =>
            queueActionPlacement?.feedback?.type === "activity-review-error" &&
            queueActionPlacement.feedback.role === "alert",
        ),
        "The actual error remains in the preceding Queue action group",
      );
  }
  records.push({ label, headerStates: states });
  states.forEach(({ header }) => stableActivityHeader(before, header));
  for (const { phase, header } of states.filter((state) => state.phase.endsWith("focus"))) {
    const focused = header.find((item) => item.focused);
    assert.ok(focused?.focusVisible, phase);
    assert.equal(focused.outline, "2px");
    assert.equal(focused.offset, "2px");
  }
}
