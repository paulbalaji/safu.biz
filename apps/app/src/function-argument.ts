import type { FunctionCandidates, TransactionAnalysis } from "@safu/core";

/** Display decoded data; never rewrite the encoded argument or signed payload. */
export function functionArgumentText(
  argument:
    | FunctionCandidates["candidates"][number]["arguments"][number]
    | TransactionAnalysis["intents"]["actions"][number]["arguments"][number],
) {
  const text =
    argument.type === "string" || typeof argument.value !== "string"
      ? JSON.stringify(argument.value, null, 2)
      : argument.value;
  // JSON escapes C0 controls, but leaves direction/format controls, C1 and Unicode
  // line separators literal. Preserve JSON layout; escape those remaining data.
  return text.replace(/[\p{Cf}\u007f-\u009f\u2028\u2029]/gu, (character) =>
    character
      .split("")
      .map((unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`)
      .join(""),
  );
}
