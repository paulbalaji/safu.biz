/** Local qualification entrypoint only; never exported by the production Worker. */
import { createApp } from "../src/index.js";
import {
  NativeCoordination,
  type NativeWorkerBindings,
} from "../src/native-coordination-worker.js";
import { NATIVE_COORDINATION_NAME } from "../src/native-coordination-http.js";
interface FixtureBindings extends NativeWorkerBindings {
  FIXTURE_OFFSET: string;
  FIXTURE_EXECUTION_DETAIL: "1";
}
export class NativeExecutionDetailLocal extends NativeCoordination {
  private readonly detailFixture: boolean;
  constructor(ctx: DurableObjectState, env: FixtureBindings) {
    super(ctx, env, { now: () => Date.now() + Number(env.FIXTURE_OFFSET) });
    this.detailFixture = env.FIXTURE_EXECUTION_DETAIL === "1";
  }
  async fetch(request: Request) {
    if (new URL(request.url).pathname !== "/fixture/execution-stats") return super.fetch(request);
    if (
      !this.detailFixture ||
      request.method !== "GET" ||
      request.headers.get("authorization") !== `Bearer ${this.env.NATIVE_COORDINATION_API_KEY}`
    )
      return new Response(null, { status: 403 });
    return Response.json({
      meta: this.ctx.storage.sql
        .exec("SELECT revision,records,bytes,scopes FROM native_coordination_meta WHERE id=1")
        .toArray(),
      proposals: this.ctx.storage.sql
        .exec("SELECT * FROM native_coordination_proposals ORDER BY id LIMIT 4")
        .toArray(),
      scopes: this.ctx.storage.sql
        .exec("SELECT * FROM native_coordination_scopes ORDER BY scope LIMIT 3")
        .toArray(),
      alarm: await this.ctx.storage.getAlarm(),
    });
  }
}
let offset = 0;
const app = createApp({ now: () => Date.now() + offset });
export default {
  async fetch(request: Request, env: FixtureBindings) {
    offset = Number(env.FIXTURE_OFFSET);
    const path = new URL(request.url).pathname;
    if (path === "/fixture/execution-stats") {
      const namespace = env.NATIVE_COORDINATION;
      if (!namespace || env.FIXTURE_EXECUTION_DETAIL !== "1")
        return new Response(null, { status: 403 });
      return namespace.getByName(NATIVE_COORDINATION_NAME).fetch(request);
    }
    return app.fetch(request, env);
  },
};
