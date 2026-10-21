import { ApiError, MAX_BODY_BYTES } from "./service-rpc.js";
export async function readJson(
  request: { headers: Headers; body: ReadableStream<Uint8Array> | null; signal?: AbortSignal },
  signal = request.signal ?? new AbortController().signal,
  maxBytes = MAX_BODY_BYTES,
): Promise<unknown> {
  if (
    request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json"
  ) {
    throw new ApiError(415, "content_type", "Expected application/json");
  }
  const declared = request.headers.get("content-length");
  if (declared && (!/^[0-9]+$/.test(declared) || Number(declared) > maxBytes)) {
    throw new ApiError(413, "body_too_large", "Request body exceeds 1 MiB");
  }
  if (!request.body) throw new ApiError(400, "invalid_json", "Expected a JSON request body");
  const body = new Uint8Array(maxBytes);
  let bytes = 0;
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new ApiError(400, "body_timeout", "Request body did not complete")),
    5000,
  );
  try {
    await request.body.pipeTo(
      new WritableStream<Uint8Array>({
        write(chunk) {
          if (chunk.byteLength > maxBytes - bytes)
            throw new ApiError(413, "body_too_large", "Request body exceeds 1 MiB");
          body.set(chunk, bytes);
          bytes += chunk.byteLength;
        },
      }),
      { signal: AbortSignal.any([signal, controller.signal]) },
    );
    try {
      return JSON.parse(
        new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(body.subarray(0, bytes)),
      );
    } catch {
      throw new ApiError(400, "invalid_json", "Expected valid JSON");
    }
  } finally {
    clearTimeout(timer);
  }
}
