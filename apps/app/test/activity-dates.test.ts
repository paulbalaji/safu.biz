import { describe, expect, it } from "vitest";
import {
  historyDateRows,
  sourceDate,
  sourceDateDetails,
  submissionAge,
} from "../src/activity-dates.js";

const now = Date.parse("2026-10-17T12:00:00Z");
const date = (age: number) => new Date(now - age).toISOString();

describe("source-reported activity dates", () => {
  it("provides a compact age while retaining future and unavailable qualifications", () => {
    expect(submissionAge("2026-10-17T11:58:00Z", now, "compact")).toBe("2m ago");
    expect(submissionAge("2026-10-18T12:00:00Z", now, "compact")).toBe("Future source date");
    expect(submissionAge(null, now, "compact")).toBe("Submission date unavailable");
  });
  it.each([
    [0, "Submitted <1m ago"],
    [59_999, "Submitted <1m ago"],
    [60_000, "Submitted 1m ago"],
    [3_599_999, "Submitted 59m ago"],
    [3_600_000, "Submitted 1h ago"],
    [86_399_999, "Submitted 23h ago"],
    [86_400_000, "Submitted 1d ago"],
    [86_400_000 * 365, "Submitted 365d ago"],
  ])("floors the duration at %i milliseconds", (age, expected) => {
    expect(submissionAge(date(age), now)).toBe(expected);
  });

  it.each([null, undefined, "", "not a date", "2026-02-30T00:00:00Z", "2026-10-17", 0, {}])(
    "keeps unavailable or invalid source dates unknown: %j",
    (input) => {
      expect(sourceDate(input, now)).toEqual({ kind: "unknown" });
      expect(submissionAge(input, now)).toBe("Submission date unavailable");
      expect(sourceDateDetails(input, now)).toBeUndefined();
    },
  );

  it("keeps future dates and an invalid display clock separate from zero age", () => {
    const future = date(-1);
    expect(sourceDate(future, now).kind).toBe("future");
    expect(submissionAge(future, now)).toBe("Future source date");
    expect(sourceDate(future, NaN)).toEqual({ kind: "unknown" });
    expect(sourceDate(future, Infinity)).toEqual({ kind: "unknown" });
  });

  it("uses instants for duration even across offsets and a DST transition", () => {
    const beforeFallback = "2026-10-25T01:30:00+01:00";
    const afterFallback = Date.parse("2026-10-25T01:30:00Z");
    expect(submissionAge(beforeFallback, afterFallback)).toBe("Submitted 1h ago");
    expect(submissionAge("2026-10-17T13:00:00+01:00", now)).toBe("Submitted <1m ago");
  });

  it("keeps the original offset and displays an explicit local timezone", () => {
    const input = "2026-10-17T12:00:00+01:00";
    expect(sourceDate(input, now)).toEqual({
      kind: "known",
      iso: input,
      milliseconds: Date.parse(input),
    });
    expect(sourceDateDetails(input, now, { locale: "en-GB", timeZone: "UTC" })).toMatch(
      /17 October 2026.*11:00:00.*UTC/,
    );
  });

  it("sorts known History instants, preserves ties, and keeps future/unknown observations distinct", () => {
    const rows = [
      { id: "unknown", time: null },
      { id: "old", time: "2026-10-16T00:00:00Z" },
      { id: "future", time: "2026-10-18T00:00:00Z" },
      { id: "new", time: "2026-10-17T00:00:00Z" },
      { id: "tie", time: "2026-10-17T01:00:00+01:00" },
      { id: "invalid", time: "not a date" },
    ];
    const original = structuredClone(rows);
    const result = historyDateRows(rows, ({ time }) => time, now, { timeZone: "UTC" });
    expect(result.map(({ row }) => row.id)).toEqual([
      "new",
      "tie",
      "old",
      "future",
      "unknown",
      "invalid",
    ]);
    expect(result.map(({ heading }) => heading)).toEqual([
      "17 October 2026",
      "17 October 2026",
      "16 October 2026",
      "Future source dates",
      "Execution date unavailable",
      "Execution date unavailable",
    ]);
    expect(rows).toEqual(original);
    expect(result[0]?.row).toBe(rows[3]);
  });

  it("groups local calendar days across a year boundary without using UTC date slices", () => {
    const rows = ["2026-01-01T00:30:00Z", "2025-12-31T23:30:00Z"];
    const utc = historyDateRows(rows, (value) => value, now, { timeZone: "UTC" });
    const pacific = historyDateRows(rows, (value) => value, now, {
      timeZone: "America/Los_Angeles",
    });
    expect(utc[0]?.group).not.toBe(utc[1]?.group);
    expect(pacific[0]?.group).toBe(pacific[1]?.group);
    expect(pacific[0]?.heading).toBe("31 December 2025");
  });

  it("groups repeated local hours at DST fallback into the same day", () => {
    const rows = ["2026-10-25T01:30:00Z", "2026-10-25T00:30:00Z"];
    const result = historyDateRows(rows, (value) => value, Date.parse("2026-10-26T00:00:00Z"), {
      timeZone: "Europe/London",
    });
    expect(result[0]?.group).toBe(result[1]?.group);
    expect(result[0]?.heading).toBe("25 October 2026");
  });
});
