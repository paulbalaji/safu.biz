import { constants } from "node:fs";
import { open } from "node:fs/promises";

const MAX_FILE_BYTES = 1024 * 1024;

export async function readJson(
  filename: string,
  signal: AbortSignal = AbortSignal.timeout(30_000),
): Promise<unknown> {
  signal.throwIfAborted();
  const file = await open(filename, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    signal.throwIfAborted();
    const before = await file.stat({ bigint: true });
    signal.throwIfAborted();
    if (!before.isFile()) throw new Error("Inputs must be regular JSON files");
    if (before.size > BigInt(MAX_FILE_BYTES)) throw new Error("Input file exceeds 1 MiB");
    const bytes = new Uint8Array(MAX_FILE_BYTES + 1);
    async function readRemaining(offset: number): Promise<number> {
      signal.throwIfAborted();
      const part = await file.read(bytes, offset, Math.min(65_536, bytes.length - offset), null);
      signal.throwIfAborted();
      const size = offset + part.bytesRead;
      if (size > MAX_FILE_BYTES) throw new Error("Input file exceeds 1 MiB");
      return part.bytesRead ? readRemaining(size) : size;
    }
    const size = await readRemaining(0);
    const after = await file.stat({ bigint: true });
    signal.throwIfAborted();
    if (
      BigInt(size) !== before.size ||
      before.size !== after.size ||
      before.mtimeNs !== after.mtimeNs ||
      before.ctimeNs !== after.ctimeNs
    )
      throw new Error("Input file changed while reading");
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, size));
    } catch {
      throw new Error("Input file is not valid UTF-8 encoded data");
    }
    return JSON.parse(text);
  } finally {
    await file.close();
  }
}
