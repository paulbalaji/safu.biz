import { z } from "zod";
import {
  type ProposalInspectionSnapshot,
  type SafeProposal,
  type VerifiedExecutedTransaction,
} from "@safu/core";
import {
  NATIVE_COORDINATION_LIMITS as LIMITS,
  nativeCoordinationBytes,
  nativeExecutionAttachmentSchema,
  nativeExecutionAttachmentResultSchema,
  nativeCoordinationConfirmationSchema,
  nativeCoordinationRecordSchema,
  nativeCoordinationQuerySchema,
  nativeCoordinationScopeSchema,
  nativeCoordinationSubmissionSchema,
  validateNativeCoordinationAdmission,
  recoverNativeCoordinationAdmission,
  type NativeCoordinationScope,
} from "@safu/core/native-coordination";

/** Actual DO SQL/transactionSync subset, also exercised against real test SQLite. */
export interface NativeCoordinationDatabase {
  sql: {
    exec(
      query: string,
      ...bindings: (string | number | null)[]
    ): {
      toArray(): Record<string, unknown>[];
    };
  };
  transactionSync<T>(action: () => T): T;
}
export class NativeCoordinationFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
    this.name = "NativeCoordinationFailure";
  }
}
/** Admission is separate from storage faults; HTTP never reflects this cause/message. */
export class NativeCoordinationAdmissionFailure extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : "Native admission is invalid", { cause });
    this.name = "NativeCoordinationAdmissionFailure";
  }
}
const signatureConfirmationSchema = z.strictObject({
  scope: nativeCoordinationScopeSchema,
  safeTxHash: nativeCoordinationConfirmationSchema.shape.safeTxHash,
  signature: nativeCoordinationSubmissionSchema.shape.confirmation.shape.signature,
});
const integer = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const metaSchema = z.strictObject({
  revision: integer,
  records: integer.max(LIMITS.proposals),
  bytes: integer.max(LIMITS.storedBytes),
  scopes: integer.max(LIMITS.scopes),
});
const scopeCountSchema = z.strictObject({ records: integer, bytes: integer });
const rowSchema = z.strictObject({
  id: z.string().max(128),
  scope: z.string().max(64),
  hash: nativeCoordinationConfirmationSchema.shape.safeTxHash,
  nonce_key: z.string().regex(/^[0-9]{78}$/),
  created_at: integer,
  expires_at: integer,
  bytes: integer.positive().max(LIMITS.recordBytes),
  confirmations: integer.positive().max(LIMITS.confirmations),
  record: z.string().max(LIMITS.recordBytes),
});
const metadataSchema = rowSchema.omit({ record: true });
const scopeKey = (scope: NativeCoordinationScope) => `${scope.chainId}:${scope.safe}`;
const recordKey = (scope: NativeCoordinationScope, hash: string) => `${scopeKey(scope)}:${hash}`;
type Admission = Awaited<ReturnType<typeof validateNativeCoordinationAdmission>>;

export function nativeCoordinationStore(
  database: NativeCoordinationDatabase,
  dependencies: {
    inspect(proposal: SafeProposal, signal: AbortSignal): Promise<ProposalInspectionSnapshot>;
    verifyExecution(
      proposal: SafeProposal,
      transactionHash: SafeProposal["safeTxHash"],
      signal: AbortSignal,
    ): Promise<VerifiedExecutedTransaction>;
    now(): number;
  },
) {
  const sql = database.sql;
  database.transactionSync(() => {
    sql.exec(`CREATE TABLE IF NOT EXISTS native_coordination_meta (
      id INTEGER PRIMARY KEY CHECK (id=1), revision INTEGER NOT NULL,
      records INTEGER NOT NULL, bytes INTEGER NOT NULL, scopes INTEGER NOT NULL)`);
    sql.exec("INSERT OR IGNORE INTO native_coordination_meta VALUES (1,0,0,0,0)");
    sql.exec(`CREATE TABLE IF NOT EXISTS native_coordination_scopes (
      scope TEXT PRIMARY KEY, records INTEGER NOT NULL, bytes INTEGER NOT NULL)`);
    sql.exec(`CREATE TABLE IF NOT EXISTS native_coordination_proposals (
      id TEXT PRIMARY KEY, scope TEXT NOT NULL, hash TEXT NOT NULL, nonce_key TEXT NOT NULL,
      created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, bytes INTEGER NOT NULL,
      confirmations INTEGER NOT NULL, record TEXT NOT NULL)`);
    sql.exec(
      "CREATE INDEX IF NOT EXISTS native_scope_nonce ON native_coordination_proposals(scope,nonce_key DESC,id)",
    );
    sql.exec(
      "CREATE INDEX IF NOT EXISTS native_expiry ON native_coordination_proposals(expires_at,id)",
    );
  });
  const meta = () =>
    metaSchema.parse(
      sql
        .exec("SELECT revision,records,bytes,scopes FROM native_coordination_meta WHERE id=1")
        .toArray()[0],
    );
  const scopeCount = (scope: string) => {
    const row = sql
      .exec("SELECT records,bytes FROM native_coordination_scopes WHERE scope=?", scope)
      .toArray()[0];
    return row ? scopeCountSchema.parse(row) : undefined;
  };
  function saveMeta(value: z.infer<typeof metaSchema>) {
    const next = metaSchema.parse(value);
    sql.exec(
      "UPDATE native_coordination_meta SET revision=?,records=?,bytes=?,scopes=? WHERE id=1",
      next.revision,
      next.records,
      next.bytes,
      next.scopes,
    );
  }
  function saved(id: string) {
    const row = sql.exec("SELECT * FROM native_coordination_proposals WHERE id=?", id).toArray()[0];
    return row ? rowSchema.parse(row) : undefined;
  }
  function decode(row: z.infer<typeof rowSchema>) {
    if (new TextEncoder().encode(row.record).byteLength !== row.bytes)
      throw new NativeCoordinationFailure(503, "native_storage_invalid");
    const input: unknown = JSON.parse(row.record);
    const record = nativeCoordinationRecordSchema.parse(input);
    if (
      recordKey(record.proposal, record.proposal.safeTxHash) !== row.id ||
      scopeKey(record.proposal) !== row.scope ||
      record.proposal.safeTxHash !== row.hash ||
      record.proposal.transaction.nonce.padStart(78, "0") !== row.nonce_key ||
      record.createdAt !== row.created_at ||
      record.expiresAt !== row.expires_at ||
      record.confirmations.length !== row.confirmations
    )
      throw new NativeCoordinationFailure(503, "native_storage_invalid");
    return record;
  }
  function clock() {
    return integer.parse(dependencies.now());
  }
  function fresh(observedAt: number) {
    const at = clock();
    if (at < observedAt || at - observedAt > LIMITS.observationMs)
      throw new NativeCoordinationFailure(409, "native_observation_expired");
    return at;
  }
  function live(row: z.infer<typeof rowSchema>, at: number) {
    if (at >= row.expires_at) throw new NativeCoordinationFailure(410, "native_proposal_expired");
    return decode(row);
  }
  let inspecting = 0;
  async function observe(proposal: SafeProposal, parent: AbortSignal) {
    parent.throwIfAborted();
    if (inspecting >= 2) throw new NativeCoordinationFailure(429, "native_admission_busy");
    const observedAt = clock();
    inspecting++;
    const signal = AbortSignal.any([parent, AbortSignal.timeout(LIMITS.observationMs)]);
    // The raw slot survives cancellation until the injected transport actually settles.
    const raw = Promise.resolve().then(() => {
      signal.throwIfAborted();
      return dependencies.inspect(proposal, signal);
    });
    const inspection = await new Promise<ProposalInspectionSnapshot>((resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      raw.then(
        (value) => {
          inspecting--;
          signal.removeEventListener("abort", abort);
          if (signal.aborted) reject(signal.reason);
          else resolve(value);
        },
        () => {
          inspecting--;
          signal.removeEventListener("abort", abort);
          if (signal.aborted) reject(signal.reason);
          else reject(new NativeCoordinationFailure(503, "native_inspection_unavailable"));
        },
      );
    });
    signal.throwIfAborted();
    return { inspection, observedAt, signal };
  }
  async function admit(...args: Parameters<typeof validateNativeCoordinationAdmission>) {
    try {
      return await validateNativeCoordinationAdmission(...args);
    } catch (error) {
      args[4].throwIfAborted();
      throw new NativeCoordinationAdmissionFailure(error);
    }
  }
  function commit(admission: Admission, signal: AbortSignal, requireExisting: boolean) {
    return database.transactionSync(() => {
      signal.throwIfAborted();
      const at = fresh(admission.observation.observedAt);
      const id = recordKey(admission.proposal, admission.proposal.safeTxHash),
        scope = scopeKey(admission.proposal),
        previous = saved(id);
      if (!previous && requireExisting)
        throw new NativeCoordinationFailure(404, "native_proposal_missing");
      const existing = previous ? live(previous, at) : undefined;
      if (existing && JSON.stringify(existing.proposal) !== JSON.stringify(admission.proposal))
        throw new NativeCoordinationFailure(409, "native_proposal_conflict");
      const prior = existing?.confirmations.find(
        ({ owner }) => owner === admission.confirmation.owner,
      );
      if (existing && prior) {
        if (prior.signature !== admission.confirmation.signature)
          throw new NativeCoordinationFailure(409, "native_confirmation_conflict");
        signal.throwIfAborted();
        fresh(admission.observation.observedAt);
        return {
          record: existing,
          created: false,
          confirmationCreated: false,
          observation: admission.observation,
        };
      }
      if ((existing?.confirmations.length ?? 0) >= LIMITS.confirmations)
        throw new NativeCoordinationFailure(429, "native_confirmation_limit");
      const record = nativeCoordinationRecordSchema.parse({
        schemaVersion: "safu.native-proposal.v1",
        proposal: admission.proposal,
        createdAt: existing?.createdAt ?? at,
        expiresAt: existing?.expiresAt ?? at + LIMITS.retentionMs,
        ...(existing?.executionReference
          ? { executionReference: existing.executionReference }
          : {}),
        confirmations: [
          ...(existing?.confirmations ?? []),
          {
            ...admission.confirmation,
            confirmedAt: at,
            observation: admission.observation,
          },
        ].sort((left, right) => left.owner.localeCompare(right.owner)),
      });
      const text = JSON.stringify(record),
        bytes = nativeCoordinationBytes(record),
        counts = meta(),
        scoped = scopeCount(scope),
        delta = bytes - (previous?.bytes ?? 0);
      if (bytes > LIMITS.recordBytes)
        throw new NativeCoordinationFailure(413, "native_record_bytes");
      if (
        counts.bytes + delta > LIMITS.storedBytes ||
        (!previous &&
          (counts.records >= LIMITS.proposals ||
            (scoped?.records ?? 0) >= LIMITS.proposalsPerSafe)) ||
        (!scoped && counts.scopes >= LIMITS.scopes)
      )
        throw new NativeCoordinationFailure(429, "native_storage_limit");
      signal.throwIfAborted();
      sql.exec(
        `INSERT INTO native_coordination_proposals VALUES (?,?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET bytes=excluded.bytes,confirmations=excluded.confirmations,record=excluded.record`,
        id,
        scope,
        record.proposal.safeTxHash,
        record.proposal.transaction.nonce.padStart(78, "0"),
        record.createdAt,
        record.expiresAt,
        bytes,
        record.confirmations.length,
        text,
      );
      sql.exec(
        `INSERT INTO native_coordination_scopes VALUES (?,?,?) ON CONFLICT(scope)
        DO UPDATE SET records=excluded.records,bytes=excluded.bytes`,
        scope,
        (scoped?.records ?? 0) + (previous ? 0 : 1),
        (scoped?.bytes ?? 0) + delta,
      );
      saveMeta({
        revision: counts.revision + 1,
        records: counts.records + (previous ? 0 : 1),
        bytes: counts.bytes + delta,
        scopes: counts.scopes + (scoped ? 0 : 1),
      });
      signal.throwIfAborted();
      if (fresh(admission.observation.observedAt) >= record.expiresAt)
        throw new NativeCoordinationFailure(410, "native_proposal_expired");
      return {
        record,
        created: previous === undefined,
        confirmationCreated: true,
        observation: admission.observation,
      };
    });
  }
  async function confirmExisting(
    request:
      | z.infer<typeof nativeCoordinationConfirmationSchema>
      | z.infer<typeof signatureConfirmationSchema>,
    parent: AbortSignal,
  ) {
    parent.throwIfAborted();
    const proposal = database.transactionSync(() => {
      const row = saved(recordKey(request.scope, request.safeTxHash));
      if (!row) throw new NativeCoordinationFailure(404, "native_proposal_missing");
      return live(row, clock()).proposal;
    });
    parent.throwIfAborted();
    const observation = await observe(proposal, parent);
    let admitted: Admission;
    if ("confirmation" in request) {
      admitted = await admit(
        proposal,
        request.confirmation,
        observation.inspection,
        observation.observedAt,
        observation.signal,
      );
    } else {
      try {
        admitted = await recoverNativeCoordinationAdmission(
          proposal,
          request.signature,
          observation.inspection,
          observation.observedAt,
          observation.signal,
        );
      } catch (error) {
        observation.signal.throwIfAborted();
        throw new NativeCoordinationAdmissionFailure(error);
      }
    }
    return commit(admitted, observation.signal, true);
  }
  function executionSnapshot(scopeInput: unknown, hashInput: unknown, signal: AbortSignal) {
    const scope = nativeCoordinationScopeSchema.parse(scopeInput),
      hash = nativeCoordinationConfirmationSchema.shape.safeTxHash.parse(hashInput);
    return database.transactionSync(() => {
      signal.throwIfAborted();
      const row = saved(recordKey(scope, hash));
      if (!row) throw new NativeCoordinationFailure(404, "native_proposal_missing");
      const record = live(row, clock());
      return { id: row.id, text: row.record, record };
    });
  }
  function executionRecheck(snapshot: ReturnType<typeof executionSnapshot>, signal: AbortSignal) {
    signal.throwIfAborted();
    const row = saved(snapshot.id);
    if (!row) throw new NativeCoordinationFailure(404, "native_proposal_missing");
    const record = live(row, clock());
    if (row.record !== snapshot.text)
      throw new NativeCoordinationFailure(409, "native_reference_stale");
    return { row, record };
  }
  function verifiedIdentity(
    verified: VerifiedExecutedTransaction,
    proposal: SafeProposal,
    transactionHash: SafeProposal["safeTxHash"],
  ) {
    if (
      verified.transactionHash !== transactionHash ||
      JSON.stringify(verified.proposal) !== JSON.stringify(proposal)
    )
      throw new NativeCoordinationFailure(503, "native_execution_identity");
  }
  return {
    async attachExecutionReference(input: unknown, signal: AbortSignal) {
      signal.throwIfAborted();
      const request = nativeExecutionAttachmentSchema.parse(input),
        snapshot = executionSnapshot(request.scope, request.safeTxHash, signal);
      const existing = snapshot.record.executionReference;
      if (existing && existing.transactionHash !== request.transactionHash)
        throw new NativeCoordinationFailure(409, "native_reference_conflict");
      const verified = await dependencies.verifyExecution(
        snapshot.record.proposal,
        request.transactionHash,
        signal,
      );
      signal.throwIfAborted();
      verifiedIdentity(verified, snapshot.record.proposal, request.transactionHash);
      return database.transactionSync(() => {
        const { row, record } = executionRecheck(snapshot, signal);
        if (record.executionReference)
          return nativeExecutionAttachmentResultSchema.parse({
            schemaVersion: "safu.native-execution-reference-result.v1",
            scope: request.scope,
            safeTxHash: request.safeTxHash,
            executionReference: record.executionReference,
            created: false,
          });
        const at = clock();
        if (at < record.createdAt || at >= record.expiresAt)
          throw new NativeCoordinationFailure(410, "native_proposal_expired");
        const next = nativeCoordinationRecordSchema.parse({
            ...record,
            executionReference: { transactionHash: request.transactionHash, attachedAt: at },
          }),
          text = JSON.stringify(next),
          bytes = nativeCoordinationBytes(next),
          delta = bytes - row.bytes,
          counts = meta(),
          scoped = scopeCount(row.scope);
        if (!scoped) throw new NativeCoordinationFailure(503, "native_storage_invalid");
        if (bytes > LIMITS.recordBytes)
          throw new NativeCoordinationFailure(413, "native_record_bytes");
        if (counts.bytes + delta > LIMITS.storedBytes)
          throw new NativeCoordinationFailure(429, "native_storage_limit");
        signal.throwIfAborted();
        sql.exec(
          "UPDATE native_coordination_proposals SET bytes=?,record=? WHERE id=?",
          bytes,
          text,
          row.id,
        );
        sql.exec(
          "UPDATE native_coordination_scopes SET bytes=? WHERE scope=?",
          scoped.bytes + delta,
          row.scope,
        );
        saveMeta({ ...counts, bytes: counts.bytes + delta, revision: counts.revision + 1 });
        return nativeExecutionAttachmentResultSchema.parse({
          schemaVersion: "safu.native-execution-reference-result.v1",
          scope: request.scope,
          safeTxHash: request.safeTxHash,
          executionReference: next.executionReference,
          created: true,
        });
      });
    },
    async verifyExistingExecution(scopeInput: unknown, hashInput: unknown, signal: AbortSignal) {
      let snapshot: ReturnType<typeof executionSnapshot>;
      try {
        snapshot = executionSnapshot(scopeInput, hashInput, signal);
      } catch (error) {
        if (error instanceof NativeCoordinationFailure && [404, 410].includes(error.status))
          throw new NativeCoordinationFailure(501, "native_compat_unsupported");
        throw error;
      }
      const reference = snapshot.record.executionReference;
      if (!reference) throw new NativeCoordinationFailure(501, "native_compat_unsupported");
      const verified = await dependencies.verifyExecution(
        snapshot.record.proposal,
        reference.transactionHash,
        signal,
      );
      signal.throwIfAborted();
      verifiedIdentity(verified, snapshot.record.proposal, reference.transactionHash);
      try {
        return database.transactionSync(() => {
          const { record } = executionRecheck(snapshot, signal);
          return { record, verified };
        });
      } catch (error) {
        if (error instanceof NativeCoordinationFailure && [404, 410].includes(error.status))
          throw new NativeCoordinationFailure(501, "native_compat_unsupported");
        throw error;
      }
    },
    async submit(input: unknown, parent: AbortSignal) {
      parent.throwIfAborted();
      const request = nativeCoordinationSubmissionSchema.parse(input);
      if (nativeCoordinationBytes(request) > LIMITS.requestBytes)
        throw new NativeCoordinationFailure(413, "native_request_bytes");
      const observation = await observe(request.proposal, parent);
      const admitted = await admit(
        request.proposal,
        request.confirmation,
        observation.inspection,
        observation.observedAt,
        observation.signal,
      );
      return commit(admitted, observation.signal, false);
    },
    async confirm(input: unknown, parent: AbortSignal) {
      parent.throwIfAborted();
      return confirmExisting(nativeCoordinationConfirmationSchema.parse(input), parent);
    },
    async confirmSignature(input: unknown, parent: AbortSignal) {
      parent.throwIfAborted();
      return confirmExisting(signatureConfirmationSchema.parse(input), parent);
    },
    get(scopeInput: unknown, hashInput: unknown, signal: AbortSignal) {
      const scope = nativeCoordinationScopeSchema.parse(scopeInput),
        hash = nativeCoordinationConfirmationSchema.shape.safeTxHash.parse(hashInput);
      return database.transactionSync(() => {
        signal.throwIfAborted();
        const row = saved(recordKey(scope, hash));
        if (!row) throw new NativeCoordinationFailure(404, "native_proposal_missing");
        const record = live(row, clock());
        signal.throwIfAborted();
        return record;
      });
    },
    list(input: unknown, signal: AbortSignal) {
      const query = nativeCoordinationQuerySchema.parse(input),
        scope = scopeKey(query.scope),
        nonce = query.nonceGte.padStart(78, "0"),
        key = `${scope}:${nonce}:${query.limit}`;
      return database.transactionSync(() => {
        signal.throwIfAborted();
        const state = meta(),
          at = clock(),
          offset = query.cursor?.offset ?? 0;
        if (
          query.cursor &&
          (query.cursor.revision !== state.revision ||
            query.cursor.key !== key ||
            at < query.cursor.observedAt)
        )
          throw new NativeCoordinationFailure(409, "native_cursor_stale");
        const rows = sql
          .exec(
            `SELECT id,scope,hash,nonce_key,created_at,expires_at,bytes,confirmations
          FROM native_coordination_proposals WHERE scope=? AND nonce_key>=? AND expires_at>?
          ORDER BY nonce_key DESC,id ASC LIMIT ? OFFSET ?`,
            scope,
            nonce,
            at,
            query.limit,
            offset,
          )
          .toArray()
          .map((row) => metadataSchema.parse(row));
        const counted = z.object({ count: integer }).parse(
          sql
            .exec(
              `SELECT COUNT(*) AS count FROM
          native_coordination_proposals WHERE scope=? AND nonce_key>=? AND expires_at>?`,
              scope,
              nonce,
              at,
            )
            .toArray()[0],
        );
        if (query.cursor && (query.cursor.count !== counted.count || offset >= counted.count))
          throw new NativeCoordinationFailure(409, "native_cursor_stale");
        signal.throwIfAborted();
        return {
          schemaVersion: "safu.native-proposals.v1" as const,
          coverage: "retained-native-records" as const,
          scope: query.scope,
          observedAt: at,
          count: counted.count,
          revision: state.revision,
          results: rows.map((row) => ({
            safeTxHash: row.hash,
            nonce: BigInt(row.nonce_key).toString(),
            createdAt: row.created_at,
            expiresAt: row.expires_at,
            confirmations: row.confirmations,
          })),
          next:
            offset + rows.length < counted.count
              ? {
                  revision: state.revision,
                  offset: offset + rows.length,
                  key,
                  count: counted.count,
                  observedAt: at,
                }
              : null,
        };
      });
    },
    cleanup(signal: AbortSignal) {
      return database.transactionSync(() => {
        signal.throwIfAborted();
        const cutoff = clock() - LIMITS.expiredIdentityMs;
        const rows = sql
          .exec(
            `SELECT id,scope,hash,nonce_key,created_at,expires_at,bytes,confirmations
          FROM native_coordination_proposals WHERE expires_at<=?
          ORDER BY expires_at,id LIMIT ?`,
            cutoff,
            LIMITS.cleanupRecords,
          )
          .toArray()
          .map((row) => metadataSchema.parse(row));
        let counts = meta();
        for (const row of rows) {
          signal.throwIfAborted();
          const scoped = scopeCount(row.scope);
          if (!scoped || scoped.records < 1 || scoped.bytes < row.bytes)
            throw new NativeCoordinationFailure(503, "native_storage_invalid");
          sql.exec("DELETE FROM native_coordination_proposals WHERE id=?", row.id);
          if (scoped.records === 1)
            sql.exec("DELETE FROM native_coordination_scopes WHERE scope=?", row.scope);
          else
            sql.exec(
              "UPDATE native_coordination_scopes SET records=?,bytes=? WHERE scope=?",
              scoped.records - 1,
              scoped.bytes - row.bytes,
              row.scope,
            );
          counts = {
            ...counts,
            records: counts.records - 1,
            bytes: counts.bytes - row.bytes,
            scopes: counts.scopes - (scoped.records === 1 ? 1 : 0),
          };
        }
        if (rows.length) saveMeta({ ...counts, revision: counts.revision + 1 });
        signal.throwIfAborted();
        return { removed: rows.length, remaining: counts.records };
      });
    },
  };
}
