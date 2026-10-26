import { DurableObject } from "cloudflare:workers";
import { inspectNativeProposal } from "./native-coordination-inspection.js";
import {
  createOwnedNativeExecutionClient,
  verifyNativeExecutedTransaction,
} from "./native-execution-detail.js";
import { readNativeSafeInfo } from "./native-safe-info.js";
import {
  NativeCoordinationController,
  NATIVE_COORDINATION_NAME,
  type NativeBindings,
} from "./native-coordination-http.js";
import { configuredChains, createRpcClient, type RpcBindings } from "./service-rpc.js";

export interface NativeWorkerBindings extends NativeBindings, RpcBindings {
  NATIVE_COORDINATION?: DurableObjectNamespace;
}

/** Dormant export only: no production binding/resource is configured by this module. */
export class NativeCoordination extends DurableObject<NativeWorkerBindings> {
  private controller: NativeCoordinationController | undefined;
  private readonly now: () => number;
  constructor(
    ctx: DurableObjectState,
    env: NativeWorkerBindings,
    options: { now?: () => number } = {},
  ) {
    super(ctx, env);
    this.now = options.now ?? Date.now;
  }
  private owned() {
    const namespace = this.env.NATIVE_COORDINATION;
    return (
      namespace !== undefined && this.ctx.id.equals(namespace.idFromName(NATIVE_COORDINATION_NAME))
    );
  }
  private current() {
    this.controller ??= new NativeCoordinationController(this.ctx.storage, this.env, {
      now: this.now,
      inspect: async (proposal, signal) => {
        signal.throwIfAborted();
        const chain = configuredChains(this.env).find(
          (entry) => entry.chainId === proposal.chainId,
        );
        if (!chain) throw new Error("Native chain is unavailable");
        return inspectNativeProposal(proposal, createRpcClient(chain, signal), signal);
      },
      verifyExecution: async (proposal, transactionHash, signal) =>
        verifyNativeExecutedTransaction(
          proposal,
          transactionHash,
          createOwnedNativeExecutionClient(this.env, proposal.chainId, signal),
          signal,
          this.env.SAFU_NATIVE_EXECUTION_PROFILE,
        ),
      readSafeInfo: async (scope, signal) => {
        signal.throwIfAborted();
        const chain = configuredChains(this.env).find((entry) => entry.chainId === scope.chainId);
        if (!chain) throw new Error("Native chain is unavailable");
        return readNativeSafeInfo(scope, createRpcClient(chain, signal), signal);
      },
      alarms: {
        get: () => this.ctx.storage.getAlarm(),
        set: (at) => this.ctx.storage.setAlarm(at),
        delete: () => this.ctx.storage.deleteAlarm(),
      },
    });
    return this.controller;
  }
  fetch(request: Request): Promise<Response> {
    if (!this.owned())
      return Promise.resolve(
        Response.json(
          { error: { code: "native_identity", message: "Unavailable" } },
          { status: 503 },
        ),
      );
    // Controller creation does no SQL/alarm work; auth/scope precede lazy storage initialization.
    return this.current().fetch(request);
  }
  async alarm() {
    if (!this.owned()) throw new Error("Native identity is unavailable");
    await this.current().alarm();
  }
}
