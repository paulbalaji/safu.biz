import { DurableObject } from "cloudflare:workers";
import { z } from "zod";
import {
  attestPublisherDeployment,
  publisherDeploymentSchema,
  type PublisherDeployment,
} from "@safu/core/publication-coordination";
import {
  PUBLICATION_JOB_LIMITS as LIMITS,
  publicationJobIdSchema,
  publicationJobPageQuerySchema,
  publicationJobScopeSchema,
  publicationJobResponseSchema,
  type PublicationJobScope,
  type PublicationJobReason,
  type PublicationJobResponse,
  type PublicationJobRecord,
} from "@safu/core/publication-jobs";
import {
  createPublicationClient,
  withPublicationOperation,
  type PublicationBackendClient,
} from "./publication-client.js";
import { scanPublicationPage } from "./publication-discovery.js";
import {
  mirrorPublication,
  readMirroredPublication,
  type PublicationBucket,
} from "./publication-mirror.js";
import {
  checkPublicationAnchor,
  publicationRecoveryRequestSchema,
  recoverPublication,
} from "./publication-recovery.js";

type StoredRecord = Omit<PublicationJobRecord, "proposal" | "status">;
interface StoredJob {
  id: string;
  scope: PublicationJobScope;
  expires: number;
  generation: number;
  state: PublicationJobResponse["state"];
  reason?: PublicationJobReason;
  from: string;
  to: string;
  cursor: string | null;
  limited: boolean;
  anchor?: { blockNumber: string; blockHash: string };
  records: StoredRecord[];
  owners: { owner: string; transactionHash: `0x${string}`; logIndex: number }[];
}
export interface PublicationJobState {
  deployment: PublisherDeployment;
  rpcUrl: string;
  jobs: StoredJob[];
  objects: { key: string; bytes: number }[];
  reservedBytes: number;
  nextStart: number;
}
interface Values {
  read(): Promise<PublicationJobState | undefined>;
  write(value: PublicationJobState): Promise<void>;
}
export interface PublicationJobStorage extends Values {
  atomic<T>(action: (values: Values) => Promise<T>): Promise<T>;
  alarm(at: number): Promise<void>;
}
export interface PublicationDiscoveryEnv {
  PUBLICATION_ARCHIVE?: R2Bucket;
}
const localUrl = z
  .string()
  .max(200)
  .refine((input) => {
    try {
      const url = new URL(input);
      return (
        url.protocol === "http:" &&
        ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) &&
        url.pathname === "/" &&
        !url.username &&
        !url.password &&
        !url.search &&
        !url.hash
      );
    } catch {
      return false;
    }
  }, "Publication jobs require a configured loopback RPC");
const contextSchema = z.strictObject({ deployment: publisherDeploymentSchema, rpcUrl: localUrl });
const startSchema = contextSchema.extend({ scope: publicationJobScopeSchema });
const retainSchema = contextSchema.extend({ request: publicationRecoveryRequestSchema });
const objectSchema = z.strictObject({
  key: z
    .string()
    .max(100)
    .regex(/^publication\/v1\/(?:envelopes|evidence)\/[0-9a-f]{64}$/),
  bytes: z.number().int().positive().max(LIMITS.responseBytes),
});
const encoder = new TextEncoder();
const bytes = (value: unknown) => encoder.encode(JSON.stringify(value)).byteLength;
const UINT256_MAX = (1n << 256n) - 1n;
const yieldRecord = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
class JobFailure extends Error {
  constructor(
    readonly reason: PublicationJobReason,
    readonly status = 503,
  ) {
    super(`Publication job ${reason}`);
  }
}
function json(value: unknown, status = 200): Response {
  const encoded = JSON.stringify(value);
  if (encoder.encode(encoded).byteLength > LIMITS.responseBytes)
    return new Response(null, { status: 413 });
  return new Response(encoded, {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}
async function body(request: Request) {
  if (!request.body) throw new Error("Missing request body");
  let size = 0;
  const chunks: Uint8Array[] = [];
  await request.body.pipeTo(
    new WritableStream<Uint8Array>({
      write(chunk) {
        size += chunk.byteLength;
        if (size > 16_384) throw new Error("Publication job request exceeds its byte limit");
        chunks.push(chunk);
      },
    }),
  );
  const input = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    input.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(input));
}
async function inOrder<T>(entries: readonly T[], visit: (entry: T) => Promise<void>) {
  const iterator = entries.values();
  async function next(): Promise<void> {
    const item = iterator.next();
    if (item.done) return;
    await visit(item.value);
    return next();
  }
  return next();
}

/** One configured deployment, finite scope jobs, and a durable conservative public-byte quota. */
export class PublicationJobController {
  private active: { id?: string; controller: AbortController } | undefined;
  constructor(
    private readonly storage: PublicationJobStorage,
    private readonly bucket: PublicationBucket | undefined,
    private readonly clientFactory: (
      rpcUrl: string,
      signal: AbortSignal,
    ) => PublicationBackendClient = createPublicationClient,
    private readonly now: () => number = Date.now,
    private readonly uuid: () => string = () => crypto.randomUUID(),
  ) {}

  private async update<T>(action: (state: PublicationJobState) => T | Promise<T>) {
    return this.storage.atomic(async (values) => {
      const state = await values.read();
      if (!state) throw new Error("Publication context is missing");
      const result = await action(state);
      if (bytes(state) > LIMITS.storedBytes) throw new JobFailure("storage_limit");
      await values.write(state);
      return result;
    });
  }
  private async configure(input: z.infer<typeof contextSchema>) {
    if (input.deployment.chainId !== 31337)
      throw new Error("Publication jobs are local-chain only");
    await this.storage.atomic(async (values) => {
      const state = await values.read();
      if (state) {
        if (
          state.rpcUrl !== input.rpcUrl ||
          JSON.stringify(state.deployment) !== JSON.stringify(input.deployment)
        )
          throw new Error("Publication context differs from this deployment actor");
        return;
      }
      await values.write({
        deployment: input.deployment,
        rpcUrl: input.rpcUrl,
        jobs: [],
        objects: [],
        reservedBytes: 0,
        nextStart: 0,
      });
    });
  }
  private async source() {
    await this.update((state) => {
      if (state.nextStart > this.now()) throw new JobFailure("source_unavailable", 429);
      state.nextStart = this.now() + LIMITS.intervalMs;
    });
  }
  /** Only mirror-produced content keys enter here. Reservations survive partial failures and expiry. */
  async reserve(input: readonly { key: string; bytes: number }[]) {
    const objects = z.array(objectSchema).max(LIMITS.objects).parse(input);
    await this.update((state) => {
      const known = new Map(state.objects.map((entry) => [entry.key, entry.bytes]));
      for (const object of objects) {
        const previous = known.get(object.key);
        if (previous !== undefined && previous !== object.bytes)
          throw new JobFailure("storage_limit");
        if (previous === undefined) {
          known.set(object.key, object.bytes);
          state.objects.push(object);
          state.reservedBytes += object.bytes;
        }
      }
      if (state.objects.length > LIMITS.objects || state.reservedBytes > LIMITS.archiveBytes)
        throw new JobFailure("storage_limit");
    });
  }
  private async schedule() {
    const state = await this.storage.read();
    if (!state) return;
    const alive = state.jobs.filter((job) => job.expires > this.now());
    const runnable = alive.some((job) => job.state === "running" || job.state === "reorg");
    const expiry = alive.reduce((minimum, job) => Math.min(minimum, job.expires), Infinity);
    if (runnable) await this.storage.alarm(Math.max(this.now() + 1, state.nextStart));
    else if (Number.isFinite(expiry)) await this.storage.alarm(expiry);
  }
  private async exclusive<T>(
    id: string | undefined,
    action: (signal: AbortSignal) => Promise<T>,
    parent?: AbortSignal,
  ) {
    if (this.active) throw new JobFailure("interrupted", 409);
    const controller = new AbortController();
    const active = { ...(id ? { id } : {}), controller };
    this.active = active;
    const abort = () => controller.abort();
    parent?.addEventListener("abort", abort, { once: true });
    if (parent?.aborted) controller.abort();
    try {
      return await withPublicationOperation(action, controller.signal);
    } finally {
      parent?.removeEventListener("abort", abort);
      if (this.active === active) this.active = undefined;
    }
  }
  private async start(input: z.infer<typeof startSchema>, signal: AbortSignal) {
    if (!this.bucket) throw new JobFailure("archive_unavailable");
    if (input.scope.chainId !== input.deployment.chainId)
      throw new Error("Publication scope chain mismatch");
    await this.configure(input);
    const existing = await this.update((state) => {
      state.jobs = state.jobs.filter((entry) => entry.expires > this.now());
      const running = state.jobs.find(
        (entry) =>
          (entry.state === "running" || entry.state === "reorg") &&
          JSON.stringify(entry.scope) === JSON.stringify(input.scope),
      );
      if (
        !running &&
        state.jobs.length >= LIMITS.scopes &&
        !state.jobs.some((entry) => entry.state !== "running" && entry.state !== "reorg")
      )
        throw new JobFailure("storage_limit", 429);
      return running;
    });
    if (existing) return this.handle(existing);
    await this.source();
    signal.throwIfAborted();
    const client = this.clientFactory(input.rpcUrl, signal);
    const attestation = await attestPublisherDeployment(input.deployment, client, signal);
    const confirmed =
      BigInt(attestation.observation.blockNumber) -
      BigInt(input.deployment.policy.confirmations - 1);
    const deploymentStart = input.scope.proposal
      ? input.deployment.approvalPublisher.deploymentBlock
      : input.deployment.proposalPublisher.deploymentBlock;
    const earliest = BigInt(deploymentStart);
    const recent = confirmed - BigInt(input.deployment.policy.maxBlocksPerJob - 1);
    const from = input.scope.fromBlock
      ? BigInt(input.scope.fromBlock)
      : recent > earliest
        ? recent
        : earliest;
    if (from < earliest || from > confirmed)
      throw new Error("Publication start is outside the confirmed deployment range");
    const limit = from + BigInt(input.deployment.policy.maxBlocksPerJob - 1);
    const to = confirmed < limit ? confirmed : limit;
    const completed = await this.update((state) => {
      signal.throwIfAborted();
      return state.jobs.find(
        (entry) =>
          entry.expires > this.now() &&
          entry.state === "complete" &&
          JSON.stringify(entry.scope) === JSON.stringify(input.scope) &&
          entry.from === from.toString() &&
          entry.to === to.toString() &&
          BigInt(entry.to) === confirmed,
      );
    });
    signal.throwIfAborted();
    if (completed) return this.handle(completed);
    const job: StoredJob = {
      id: publicationJobIdSchema.parse(this.uuid()),
      scope: input.scope,
      expires: this.now() + LIMITS.ttlMs,
      generation: 0,
      state: "running",
      from: from.toString(),
      to: to.toString(),
      cursor: from.toString(),
      limited: to < confirmed,
      records: [],
      owners: [],
    };
    signal.throwIfAborted();
    await this.update((state) => {
      signal.throwIfAborted();
      state.jobs = state.jobs.filter(
        (entry) =>
          entry.expires > this.now() &&
          (entry.state === "running" ||
            entry.state === "reorg" ||
            JSON.stringify(entry.scope) !== JSON.stringify(input.scope)),
      );
      if (state.jobs.length >= LIMITS.scopes) {
        const oldest = state.jobs
          .filter((entry) => entry.state !== "running" && entry.state !== "reorg")
          .reduce<StoredJob | undefined>(
            (previous, entry) => (!previous || entry.expires < previous.expires ? entry : previous),
            undefined,
          );
        if (!oldest) throw new JobFailure("storage_limit", 429);
        state.jobs = state.jobs.filter((entry) => entry.id !== oldest.id);
      }
      state.jobs.push(job);
    });
    await this.schedule();
    return this.handle(job);
  }
  private handle(job: StoredJob) {
    return {
      schemaVersion: "safu.publication-job.v1" as const,
      jobId: job.id,
      scope: job.scope,
      expiresAt: new Date(job.expires).toISOString(),
    };
  }
  private async anchored(job: StoredJob, client: PublicationBackendClient, signal: AbortSignal) {
    const anchors = new Map<string, string>();
    if (job.anchor) anchors.set(job.anchor.blockNumber, job.anchor.blockHash);
    // A selected proposal may be newer than the approval page's end anchor.
    for (const record of job.records) {
      if (!job.anchor || BigInt(record.inclusion.blockNumber) > BigInt(job.anchor.blockNumber))
        anchors.set(record.inclusion.blockNumber, record.inclusion.blockHash);
    }
    let matches = true;
    await inOrder([...anchors], async ([number, expectedHash]) => {
      signal.throwIfAborted();
      const header = await client.getBlock({ blockNumber: BigInt(number) });
      signal.throwIfAborted();
      if (header.number !== BigInt(number) || header.hash?.toLowerCase() !== expectedHash)
        matches = false;
    });
    return matches;
  }
  private async reorg(job: StoredJob) {
    await this.update((state) => {
      const current = state.jobs.find((entry) => entry.id === job.id);
      if (!current || current.generation !== job.generation) return;
      delete current.anchor;
      current.generation += 1;
      current.state = "reorg";
      current.reason = "reorg";
      current.cursor = current.from;
      current.records = [];
      current.owners = [];
    });
    await this.schedule();
  }
  private async read(id: string, offset: number, signal: AbortSignal) {
    const state = await this.storage.read();
    const job = state?.jobs.find((entry) => entry.id === id);
    if (!state || !job) return new Response(null, { status: 404 });
    if (job.expires <= this.now()) return new Response(null, { status: 410 });
    if (!this.bucket) throw new JobFailure("archive_unavailable");
    if (job.anchor) {
      await this.source();
      if (!(await this.anchored(job, this.clientFactory(state.rpcUrl, signal), signal))) {
        await this.reorg(job);
        const refreshed = (await this.storage.read())?.jobs.find((entry) => entry.id === id);
        if (!refreshed) throw new Error("Publication job disappeared");
        return json(this.response(refreshed, 0, []));
      }
    }
    const records: PublicationJobRecord[] = [];
    await inOrder(job.records.slice(offset, offset + LIMITS.recordsPerRead), async (record) => {
      signal.throwIfAborted();
      const recovered = await readMirroredPublication(
        { envelopeHash: record.envelopeHash, evidenceHash: record.evidenceHash },
        this.bucketRequired(),
        { signal, yield: yieldRecord },
      );
      if (recovered.status === "missing") throw new JobFailure("archive_unavailable");
      if (
        recovered.proposal.chainId !== job.scope.chainId ||
        recovered.proposal.safe !== job.scope.safe
      )
        throw new Error("Publication archive scope differs");
      records.push({ ...record, proposal: recovered.proposal, status: "retained-candidate" });
    });
    signal.throwIfAborted();
    if (
      job.anchor &&
      !(await this.anchored(job, this.clientFactory(state.rpcUrl, signal), signal))
    ) {
      await this.reorg(job);
      throw new JobFailure("reorg", 409);
    }
    return json(this.response(job, offset, records));
  }
  private response(
    job: StoredJob,
    offset: number,
    records: PublicationJobRecord[],
  ): PublicationJobResponse {
    const nextOffset = offset + records.length;
    return publicationJobResponseSchema.parse({
      ...this.handle(job),
      state: job.state,
      ...(job.reason ? { reason: job.reason } : {}),
      coverage: {
        status: "rpc-reported-range",
        fromBlock: job.from,
        toBlock: job.to,
        nextFromBlock: job.cursor,
        ...(job.anchor ? { anchor: job.anchor } : {}),
        complete: job.state === "complete",
      },
      offset,
      nextOffset: nextOffset < job.records.length ? nextOffset : null,
      records,
    });
  }
  private bucketRequired() {
    if (!this.bucket) throw new JobFailure("archive_unavailable");
    return this.bucket;
  }
  private async retain(input: z.infer<typeof retainSchema>, signal: AbortSignal) {
    const bucket = this.bucketRequired();
    await this.configure(input);
    await this.source();
    signal.throwIfAborted();
    const client = this.clientFactory(input.rpcUrl, signal);
    const recovery = await recoverPublication(input.request, input.deployment, client, {
      signal,
      yield: yieldRecord,
    });
    signal.throwIfAborted();
    const mirror = await mirrorPublication(recovery, bucket, this, { signal, yield: yieldRecord });
    signal.throwIfAborted();
    const sourceBlocks =
      recovery.evidence.kind === "proposal"
        ? [recovery.evidence.value.block]
        : recovery.evidence.value.receipts.map((entry) => entry.block);
    const sources = new Map<string, string>();
    for (const block of sourceBlocks) {
      const previous = sources.get(block.number);
      if (previous !== undefined && previous !== block.hash) throw new JobFailure("reorg", 409);
      sources.set(block.number, block.hash);
    }
    await inOrder([...sources], async ([number, expectedHash]) => {
      signal.throwIfAborted();
      const block = await client.getBlock({ blockNumber: BigInt(number) });
      signal.throwIfAborted();
      if (block.number !== BigInt(number) || block.hash?.toLowerCase() !== expectedHash)
        throw new JobFailure("reorg", 409);
    });
    await checkPublicationAnchor(recovery.attestation, client, signal);
    signal.throwIfAborted();
    return { recovery, mirror };
  }
  async fetch(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url);
      if (request.method === "POST" && url.pathname === "/start") {
        const input = startSchema.parse(await body(request));
        return json(
          await this.exclusive(undefined, (signal) => this.start(input, signal), request.signal),
        );
      }
      if (request.method === "POST" && url.pathname === "/retain") {
        const input = retainSchema.parse(await body(request));
        return json(
          await this.exclusive(undefined, (signal) => this.retain(input, signal), request.signal),
        );
      }
      if (
        [...url.searchParams.keys()].some((key) => !["id", "offset"].includes(key)) ||
        [...url.searchParams.keys()].some((key) => url.searchParams.getAll(key).length !== 1)
      )
        return new Response(null, { status: 400 });
      const id = publicationJobIdSchema.parse(url.searchParams.get("id"));
      if (request.method === "DELETE" && url.pathname === "/cancel") {
        if (this.active?.id === id) this.active.controller.abort();
        const found = await this.update((state) => {
          const job = state.jobs.find((entry) => entry.id === id);
          if (!job) return false;
          job.generation += 1;
          job.state = "cancelled";
          job.reason = "cancelled";
          return true;
        });
        await this.schedule();
        return new Response(null, { status: found ? 204 : 404 });
      }
      if (request.method === "GET" && url.pathname === "/read") {
        const raw = url.searchParams.get("offset") ?? "0";
        if (!/^(0|[1-9][0-9]?)$/.test(raw)) return new Response(null, { status: 400 });
        const { offset } = publicationJobPageQuerySchema.parse({ offset: Number(raw) });
        return await this.exclusive(id, (signal) => this.read(id, offset, signal), request.signal);
      }
      return new Response(null, { status: 405 });
    } catch (error) {
      const reason = error instanceof JobFailure ? error.reason : "interrupted";
      return json(
        { error: { code: reason, message: "Publication job request could not be completed" } },
        error instanceof JobFailure ? error.status : 400,
      );
    }
  }

  private async page(state: PublicationJobState, job: StoredJob, signal: AbortSignal) {
    const bucket = this.bucketRequired();
    const client = this.clientFactory(state.rpcUrl, signal);
    if (!(await this.anchored(job, client, signal))) {
      await this.reorg(job);
      return;
    }
    if (job.cursor === null) throw new Error("Completed publication cursor is not runnable");
    const from = BigInt(job.cursor);
    const end = from + 9n < BigInt(job.to) ? from + 9n : BigInt(job.to);
    const discovered = await scanPublicationPage(
      {
        chainId: job.scope.chainId,
        safe: job.scope.safe,
        fromBlock: from.toString(),
        toBlock: end.toString(),
        ...(job.scope.proposal ? { proposal: job.scope.proposal } : {}),
      },
      state.deployment,
      client,
      { signal, yield: yieldRecord },
    );
    const records = [...job.records];
    const owners = [...job.owners];
    async function recoveredRecord(request: z.infer<typeof publicationRecoveryRequestSchema>) {
      return recoverPublication(request, state.deployment, client, { signal, yield: yieldRecord });
    }
    const retain = async (
      request: z.infer<typeof publicationRecoveryRequestSchema>,
      inclusion: StoredRecord["inclusion"],
    ) => {
      signal.throwIfAborted();
      const recovered = await recoveredRecord(request);
      signal.throwIfAborted();
      let mirror;
      try {
        mirror = await mirrorPublication(recovered, bucket, this, { signal, yield: yieldRecord });
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof JobFailure) throw error;
        throw new JobFailure("archive_unavailable");
      }
      const record: StoredRecord = {
        proposalReference: recovered.references.proposal,
        approvals: recovered.references.approvals,
        inclusion,
        envelopeHash: mirror.envelopeHash,
        evidenceHash: mirror.evidenceHash,
      };
      const found = records.findIndex((entry) => entry.envelopeHash === record.envelopeHash);
      if (found < 0) records.push(record);
      else records[found] = record;
    };
    if (discovered.kind === "proposals") {
      await inOrder(discovered.page.publications, async (publication) => {
        await retain(
          {
            chainId: job.scope.chainId,
            proposal: {
              transactionHash: publication.reference.transactionHash,
              logIndex: publication.reference.logIndex,
            },
            approvals: [],
          },
          publication.inclusion,
        );
      });
    } else {
      for (const approval of discovered.page.approvals) {
        if (!owners.some((entry) => entry.owner === approval.owner))
          owners.push({
            owner: approval.owner,
            transactionHash: approval.reference.transactionHash,
            logIndex: approval.reference.logIndex,
          });
      }
      if (owners.length > 32) throw new JobFailure("page_limit");
      await retain(
        {
          chainId: job.scope.chainId,
          proposal: {
            transactionHash: discovered.page.proposalPublication.reference.transactionHash,
            logIndex: discovered.page.proposalPublication.reference.logIndex,
          },
          approvals: owners.map(({ transactionHash, logIndex }) => ({ transactionHash, logIndex })),
        },
        discovered.page.proposalPublication.inclusion,
      );
    }
    signal.throwIfAborted();
    if (!(await this.anchored(job, client, signal))) {
      await this.reorg(job);
      return;
    }
    const pageHeader = await client.getBlock({ blockNumber: end });
    signal.throwIfAborted();
    if (
      pageHeader.number !== end ||
      pageHeader.hash?.toLowerCase() !== discovered.page.coverage.anchor.blockHash
    ) {
      await this.reorg(job);
      return;
    }
    if (
      !(await this.anchored(
        { ...job, records, anchor: discovered.page.coverage.anchor },
        client,
        signal,
      ))
    ) {
      await this.reorg(job);
      return;
    }
    await this.update((current) => {
      signal.throwIfAborted();
      const target = current.jobs.find((entry) => entry.id === job.id);
      if (!target || target.generation !== job.generation || target.state === "cancelled") return;
      target.records = records;
      target.owners = owners;
      target.anchor = discovered.page.coverage.anchor;
      target.cursor = end === UINT256_MAX ? null : (end + 1n).toString();
      const complete = end === BigInt(job.to);
      target.state = complete ? (job.limited ? "stopped" : "complete") : "running";
      delete target.reason;
      if (complete && job.limited) target.reason = "window_limit";
    });
  }
  async alarm(): Promise<void> {
    if (this.active) {
      await this.storage.alarm(this.now() + LIMITS.intervalMs);
      return;
    }
    let selected: StoredJob | undefined;
    try {
      await this.exclusive(undefined, async (signal) => {
        if (!(await this.storage.read())) return;
        await this.update((state) => {
          state.jobs = state.jobs.filter((job) => job.expires > this.now());
        });
        const state = await this.storage.read();
        const job = state?.jobs.find(
          (entry) => entry.state === "running" || entry.state === "reorg",
        );
        if (!state || !job || state.nextStart > this.now()) return;
        selected = job;
        if (this.active) this.active.id = job.id;
        await this.source();
        signal.throwIfAborted();
        const runnable = await this.update((current) => {
          const fresh = current.jobs.find((entry) => entry.id === job.id);
          if (
            !fresh ||
            fresh.generation !== job.generation ||
            (fresh.state !== "running" && fresh.state !== "reorg")
          )
            return false;
          current.jobs = [...current.jobs.filter((entry) => entry.id !== job.id), fresh];
          return true;
        });
        if (!runnable) return;
        signal.throwIfAborted();
        await this.page(state, job, signal);
      });
    } catch (error) {
      if (selected) {
        const failed = selected;
        await this.update((state) => {
          const job = state.jobs.find((entry) => entry.id === failed.id);
          if (!job || job.generation !== failed.generation || job.state === "cancelled") return;
          job.state = "stopped";
          job.reason = error instanceof JobFailure ? error.reason : "source_unavailable";
        });
      }
    } finally {
      await this.schedule();
    }
  }
}

/** Persisted public references and quotas in SQLite-backed KV; immutable bytes live in R2. */
export class PublicationDiscoveryJob extends DurableObject<PublicationDiscoveryEnv> {
  private readonly controller: PublicationJobController;
  constructor(ctx: DurableObjectState, env: PublicationDiscoveryEnv) {
    super(ctx, env);
    this.controller = new PublicationJobController(
      {
        read: () => ctx.storage.get<PublicationJobState>("publication"),
        write: (value) => ctx.storage.put("publication", value),
        atomic: (action) =>
          ctx.storage.transaction((transaction) =>
            action({
              read: () => transaction.get<PublicationJobState>("publication"),
              write: (value) => transaction.put("publication", value),
            }),
          ),
        alarm: (at) => ctx.storage.setAlarm(at),
      },
      env.PUBLICATION_ARCHIVE,
    );
  }
  fetch(request: Request) {
    return this.controller.fetch(request);
  }
  alarm() {
    return this.controller.alarm();
  }
}
