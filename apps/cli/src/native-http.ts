/** Existing native commands are explicit owned-loopback consumers, never hosted fallbacks. */
export function nativeConnection(
  baseInput: string,
  tokenEnv: string,
  kind: "reference" | "list" | "get",
) {
  const base = new URL(baseInput);
  const label =
    kind === "reference" ? "Native reference" : kind === "list" ? "Native list" : "Native get";
  if (
    base.protocol !== "http:" ||
    base.hostname !== "127.0.0.1" ||
    !base.port ||
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    base.pathname !== "/"
  )
    throw new Error(`${label} requires an explicit owned loopback service URL.`);
  if (!/^[A-Z_][A-Z0-9_]*$/.test(tokenEnv))
    throw new Error("Invalid token environment variable name.");
  const token = process.env[tokenEnv];
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token))
    throw new Error(`${label} token is unavailable.`);
  return { base, token };
}

/** Shared existing streaming bound; callers retain their operation-specific status/schema checks. */
export async function readNativeJson(
  response: Response,
  signal: AbortSignal,
  maximum: 16384 | 65536 | 1048576,
): Promise<unknown> {
  const declared = response.headers.get("content-length");
  if (
    !response.ok ||
    response.redirected ||
    (declared !== null && (!/^[0-9]+$/.test(declared) || Number(declared) > maximum))
  ) {
    await response.body?.cancel();
    throw new Error("native_response");
  }
  if (!response.body) throw new Error("native_response");
  const bytes = new Uint8Array(maximum);
  let size = 0;
  await response.body.pipeTo(
    new WritableStream<Uint8Array>({
      write(chunk) {
        if (chunk.byteLength > bytes.byteLength - size) throw new Error("native_response");
        bytes.set(chunk, size);
        size += chunk.byteLength;
      },
    }),
    { signal },
  );
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, size)));
}
