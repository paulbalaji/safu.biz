import { createServer, type Server } from "node:http";
import { once } from "node:events";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import { createOwnedNativeExecutionClient } from "../src/native-execution-detail.js";

// Real Node HTTP verifies no-follow and 200-only behavior. The separately saved
// Worker diagnostic proves Workerd's Request constructor rejects redirect:error;
// this test does not claim Node reproduces that engine-specific constructor.
const servers: Server[] = [];
afterEach(async () => {
  await servers
    .splice(0)
    .reverse()
    .reduce(async (previous, server) => {
      await previous;
      server.closeAllConnections();
      await new Promise<void>((done, reject) => {
        const cleanupTimer = setTimeout(
          () => reject(new Error("Transport test close timed out")),
          1000,
        );
        server.close((error) => {
          clearTimeout(cleanupTimer);
          if (error) reject(error);
          else done();
        });
      });
    }, Promise.resolve());
});
async function listen(server: Server) {
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing owned test address");
  return `http://127.0.0.1:${address.port}/`;
}
const chainRequest = z.strictObject({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.number().int().nonnegative(), z.string()]),
  method: z.literal("eth_chainId"),
  params: z.array(z.unknown()).optional(),
});
it.each([200, 302, 307])(
  "owned transport accepts only 200 and never follows status %i",
  async (status) => {
    let originCalls = 0;
    let targetCalls = 0;
    let boundaryFailed = false;
    const target = await listen(
      createServer((_request, response) => {
        targetCalls++;
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ jsonrpc: "2.0", id: 0, result: "0x539" }));
      }),
    );
    const origin = await listen(
      createServer(async (request, response) => {
        try {
          originCalls++;
          expect(originCalls).toBe(1);
          expect(request.method).toBe("POST");
          expect(request.url).toBe("/");
          let size = 0;
          const chunks: Buffer[] = [];
          for await (const chunk of request) {
            const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            size += bytes.length;
            if (size > 4096) throw new Error("Controlled request exceeded 4KiB");
            chunks.push(bytes);
          }
          const packet = chainRequest.parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
          response.writeHead(status, {
            "content-type": "application/json",
            ...(status === 200 ? {} : { location: target }),
          });
          // Even a redirect carrying a valid RPC result must refuse, independently
          // of the target counter that proves no second HTTP request was made.
          response.end(JSON.stringify({ jsonrpc: "2.0", id: packet.id, result: "0x539" }));
        } catch {
          boundaryFailed = true;
          if (!response.headersSent) response.writeHead(500);
          response.end();
        }
      }),
    );
    const client = createOwnedNativeExecutionClient(
      {
        SAFU_NATIVE_EXECUTION_PROFILE: "owned-geth-path-v7",
        SAFU_RPC_URLS_JSON: JSON.stringify({
          1337: { name: "Owned HTTP boundary", rpcUrl: origin },
        }),
      },
      1337,
      AbortSignal.timeout(2000),
    );
    if (status === 200) expect(await client.getChainId()).toBe(1337);
    else await expect(client.getChainId()).rejects.toBeInstanceOf(Error);
    expect(originCalls).toBe(1);
    expect(targetCalls).toBe(0);
    expect(boundaryFailed).toBe(false);
  },
);
