import { safeImportRowSchema } from "@safu/core/safe-import";

const dateSchema = safeImportRowSchema.shape.source.shape.submissionDate;
type SourceDate =
  | { kind: "known" | "future"; iso: string; milliseconds: number }
  | { kind: "unknown" };

/** Imported source dates are display evidence, never receipt or pending-state proof. */
export function sourceDate(input: unknown, now: number): SourceDate {
  const parsed = dateSchema.safeParse(input);
  if (!parsed.success || parsed.data === null || !Number.isFinite(now)) return { kind: "unknown" };
  const milliseconds = Date.parse(parsed.data);
  if (!Number.isFinite(milliseconds)) return { kind: "unknown" };
  return { kind: milliseconds > now ? "future" : "known", iso: parsed.data, milliseconds };
}

export function submissionAge(
  input: unknown,
  now: number,
  format: "sentence" | "compact" = "sentence",
): string {
  const date = sourceDate(input, now);
  if (date.kind === "unknown") return "Submission date unavailable";
  if (date.kind === "future") return "Future source date";
  const prefix = format === "compact" ? "" : "Submitted ";
  const minutes = Math.floor((now - date.milliseconds) / 60_000);
  if (minutes === 0) return `${prefix}<1m ago`;
  if (minutes < 60) return `${prefix}${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${prefix}${hours}h ago`;
  return `${prefix}${Math.floor(hours / 24)}d ago`;
}

export interface ActivityDateOptions {
  locale?: string;
  timeZone?: string;
}

export function sourceDateDetails(
  input: unknown,
  now: number,
  options: ActivityDateOptions = {},
): string | undefined {
  const date = sourceDate(input, now);
  if (date.kind === "unknown") return undefined;
  return new Intl.DateTimeFormat(options.locale ?? "en-GB", {
    dateStyle: "long",
    timeStyle: "long",
    ...(options.timeZone === undefined ? {} : { timeZone: options.timeZone }),
  }).format(date.milliseconds);
}

/** Stable source-time ordering for History only. Queue keeps its canonical nonce order. */
export function historyDateRows<T>(
  rows: readonly T[],
  readDate: (row: T) => unknown,
  now: number,
  options: ActivityDateOptions = {},
): { row: T; group: string; heading: string }[] {
  const timezone = options.timeZone === undefined ? {} : { timeZone: options.timeZone };
  const dayKey = new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    ...timezone,
  });
  const dayLabel = new Intl.DateTimeFormat(options.locale ?? "en-GB", {
    year: "numeric",
    month: "long",
    day: "numeric",
    ...timezone,
  });
  const rank = (date: SourceDate) => (date.kind === "known" ? 0 : date.kind === "future" ? 1 : 2);
  return rows
    .map((row, index) => ({ row, index, date: sourceDate(readDate(row), now) }))
    .sort((left, right) => {
      const order = rank(left.date) - rank(right.date);
      if (order !== 0) return order;
      if (left.date.kind === "known" && right.date.kind === "known")
        return right.date.milliseconds - left.date.milliseconds || left.index - right.index;
      return left.index - right.index;
    })
    .map(({ row, date }) => ({
      row,
      group: date.kind === "known" ? dayKey.format(date.milliseconds) : date.kind,
      heading:
        date.kind === "known"
          ? dayLabel.format(date.milliseconds)
          : date.kind === "future"
            ? "Future source dates"
            : "Execution date unavailable",
    }));
}
