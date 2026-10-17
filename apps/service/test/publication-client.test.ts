import { createServer, type ServerResponse } from "node:http";
import { once } from "node:events";
import { describe, expect, it, vi } from "vitest";
import {
  createPublicationClient,
  withPublicationOperation,
  PUBLICATION_OPERATION_MS,
  PUBLICATION_RPC_RESPONSE_BYTES,
} from "../src/publication-client.js";

async function serverFixture(reply: (response: ServerResponse) => void) {
  let calls = 0;
  let redirectedCalls = 0;
  const server = createServer((request, response) => {
    calls++;
    if (request.url === "/redirected") redirectedCalls++;
    request.resume();
    reply(response);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("Missing local test port");
  return {
    url: `http://127.0.0.1:${address.port}`,
    calls: () => calls,
    redirectedCalls: () => redirectedCalls,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

describe("dedicated bounded publication RPC", () => {
  it("uses a real loopback RPC transport and refuses chain submission before network work", async () => {
    const f = await serverFixture((response) =>
      response.end('{"jsonrpc":"2.0","id":1,"result":"0x7a69"}'),
    );
    try {
      const client = createPublicationClient(f.url, new AbortController().signal);
      expect(await client.getChainId()).toBe(31337);
      await expect(
        client.request({ method: "eth_sendRawTransaction", params: ["0x00"] }),
      ).rejects.toThrow();
      expect(f.calls()).toBe(1);
    } finally {
      await f.close();
    }
  });
  it("does not follow redirects or retry provider failures", async () => {
    const f = await serverFixture((response) => {
      response.writeHead(302, { location: "/redirected" });
      response.end();
    });
    try {
      await expect(
        createPublicationClient(f.url, new AbortController().signal).getChainId(),
      ).rejects.toThrow();
      expect(f.calls()).toBe(1);
      expect(f.redirectedCalls()).toBe(0);
    } finally {
      await f.close();
    }
  });
  it.each(["declared", "streamed"])(
    "refuses %s oversized bodies before JSON parsing without retrying",
    async (kind) => {
      const f = await serverFixture((response) => {
        response.writeHead(200, {
          "content-type": "application/json",
          ...(kind === "declared"
            ? { "content-length": String(PUBLICATION_RPC_RESPONSE_BYTES + 1) }
            : {}),
        });
        response.write('{"jsonrpc":"2.0","id":1,"result":"');
        response.end("a".repeat(PUBLICATION_RPC_RESPONSE_BYTES + 1));
      });
      try {
        await expect(
          createPublicationClient(f.url, new AbortController().signal).getChainId(),
        ).rejects.toThrow();
        expect(f.calls()).toBe(1);
      } finally {
        await f.close();
      }
    },
  );
  it("passes cancellation through actual HTTP transport", async () => {
    const f = await serverFixture(() => {});
    try {
      const controller = new AbortController();
      const pending = createPublicationClient(f.url, controller.signal).getChainId();
      const refused = expect(pending).rejects.toThrow();
      controller.abort();
      await refused;
      expect(f.calls()).toBeLessThanOrEqual(1);
    } finally {
      await f.close();
    }
  });
});

describe("publication operation deadline", () => {
  it("refuses an already cancelled parent before invoking work", async () => {
    const action = vi.fn(async () => 1);
    const controller = new AbortController();
    controller.abort();
    await expect(withPublicationOperation(action, controller.signal)).rejects.toThrow();
    expect(action).not.toHaveBeenCalled();
  });
  it("aborts once at the total deadline and rejects even an uncooperative pending phase", async () => {
    vi.useFakeTimers();
    try {
      let signal: AbortSignal | undefined;
      const pending = withPublicationOperation((current) => {
        signal = current;
        return new Promise<never>(() => {});
      });
      const refused = expect(pending).rejects.toThrow(/cancelled or timed out/);
      await vi.advanceTimersByTimeAsync(PUBLICATION_OPERATION_MS);
      await refused;
      expect(signal?.aborted).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
  it("catches a parent cancellation performed synchronously by a phase", async () => {
    const controller = new AbortController();
    await expect(
      withPublicationOperation(async () => {
        controller.abort();
        return new Promise<never>(() => {});
      }, controller.signal),
    ).rejects.toThrow();
  });
  it("does not admit a settled value after its phase synchronously cancelled the context", async () => {
    const controller = new AbortController();
    await expect(
      withPublicationOperation(async () => {
        controller.abort();
        return 1;
      }, controller.signal),
    ).rejects.toThrow();
  });
});
