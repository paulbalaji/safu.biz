import { MAX_RECOVERY_BYTES } from "./input.js";

export function download(value: unknown, filename: string) {
  const text = JSON.stringify(value);
  if (new TextEncoder().encode(text).byteLength > MAX_RECOVERY_BYTES)
    throw new Error("Export exceeds 1 MiB.");
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
