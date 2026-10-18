import { DurableObject } from "cloudflare:workers";
import { RetainedImportController } from "../src/retained-imports.js";
import { retainedImportStorage } from "../src/retained-import-storage.js";
import { retainedImportObjectName } from "@safu/core/retained-imports";

// Loopback-only synthetic test entrypoint. It is not exported by the production Worker.
interface FixtureEnv {
  ARCHIVE: DurableObjectNamespace;
  FIXTURE_NOW: string;
}
const scope = { chainId: 1, safe: "0x1111111111111111111111111111111111111111" };
export class RetainedImportsFixture extends DurableObject<FixtureEnv> {
  private readonly controller: RetainedImportController;
  private readonly storage: DurableObjectStorage;
  constructor(ctx: DurableObjectState, env: FixtureEnv) {
    super(ctx, env);
    this.storage = ctx.storage;
    this.controller = new RetainedImportController(
      retainedImportStorage(ctx.storage),
      {
        confirm: async (input) => input.reservationId === "00000000-0000-4000-8000-000000000020",
      },
      () => Number(env.FIXTURE_NOW),
    );
  }
  alarm() {
    return this.controller.alarm();
  }
  async fetch(request: Request) {
    if (new URL(request.url).pathname === "/fixture/bytes" && request.method === "GET") {
      const values = [...(await this.storage.list()).values()];
      const sizes = values.map(
        (value) => new TextEncoder().encode(JSON.stringify(value)).byteLength,
      );
      return Response.json({
        bytes: sizes.reduce((sum, size) => sum + size, 0),
        maxRecordBytes: Math.max(0, ...sizes),
        records: sizes.length,
      });
    }
    if (new URL(request.url).pathname === "/fixture/alarm" && request.method === "POST") {
      await this.controller.alarm();
      return new Response(null, { status: 204 });
    }
    return this.controller.fetch(request);
  }
}
export default {
  fetch(request: Request, env: FixtureEnv) {
    const url = new URL(request.url);
    if (!["127.0.0.1", "localhost"].includes(url.hostname))
      return new Response(null, { status: 403 });
    if (url.pathname === "/health") return Response.json({ status: "ok" });
    return env.ARCHIVE.getByName(retainedImportObjectName(scope)).fetch(request);
  },
};
