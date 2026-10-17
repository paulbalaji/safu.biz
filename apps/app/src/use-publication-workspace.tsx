import { useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { z } from "zod";
import type { Address, EIP1193Provider } from "viem";
import {
  ownerSignatureSchema,
  publicationReferenceSchema,
  type PublicationReference,
  parseProposal,
  type OwnerSignature,
  type SafeProposal,
} from "@safu/core";
import { recoverPublishedEoaSignatures } from "@safu/core/approval-publication";
import type { PublicationPlan, PublicationRequest } from "@safu/core/publication-coordination";
import { api, AppError } from "./api.js";
import { downloadJson } from "./proposals.js";
import { buildRoute, safeRoute } from "./account-routes.js";
import type { WalletIdentity } from "./wallet.js";
import { readPublicationJob } from "./publication-job-client.js";
import { readPublicationReceipt } from "./publication-receipt-client.js";
import { prepareBrowserPublication, submitBrowserPublication } from "./publication.js";
import { createPublicationJournal, type PublicationSubmission } from "./publication-submission.js";
import { parsePublicationRecord, type PublishedRecord } from "./publication-discovery.js";
import { PublicationControls } from "./components/PublicationControls.js";
import { PublishedActivity, type PublishedActivityResult } from "./components/PublishedActivity.js";

interface WorkspaceOptions {
  account?: { chainId: number; safe: Address } | undefined;
  proposal?: SafeProposal | undefined;
  signature?: OwnerSignature | undefined;
  wallet?: WalletIdentity | undefined;
  provider?: EIP1193Provider | undefined;
  busy: boolean;
  active: boolean;
  foreground: boolean;
  transactionHash?: string | undefined;
  revision: MutableRefObject<number>;
  walletRequestOpen: MutableRefObject<boolean>;
  setWalletBusy(value: boolean): void;
  onOpenEvidence(text: string): Promise<void>;
}
const recoveryPacket = z.object({
  proposal: z.unknown(),
  envelopeHash: z.string(),
  references: z.object({ proposal: z.unknown(), approvals: z.array(z.unknown()) }),
  evidence: z.strictObject({
    kind: z.enum(["proposal", "proposal-and-approvals"]),
    value: z.unknown(),
  }),
});
const select = (reference: { transactionHash: string; logIndex: number }) => ({
  transactionHash: reference.transactionHash,
  logIndex: reference.logIndex,
});
function pause(signal: AbortSignal, milliseconds = 2000) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const done = () => {
      signal.removeEventListener("abort", abort);
      resolve();
    };
    const timer = setTimeout(done, milliseconds);
    const abort = () => {
      clearTimeout(timer);
      reject(new AppError("Discovery paused."));
    };
    signal.addEventListener("abort", abort, { once: true });
  });
}

/** Connect existing publication primitives without adding a browser authority store. */
export function usePublicationWorkspace(options: WorkspaceOptions) {
  const current = useRef(options);
  current.current = options;
  const journal = useMemo(() => createPublicationJournal(), []);
  const [attempt, setAttempt] = useState<PublicationSubmission>();
  const [journalWarning, setJournalWarning] = useState<string>();
  const [configuration, setConfiguration] =
    useState<Awaited<ReturnType<typeof api.publicationConfig>>>();
  const deployment = configuration?.deployment ?? undefined;
  const [plan, setPlan] = useState<PublicationPlan>();
  const [error, setError] = useState<string>();
  const [message, setMessage] = useState<string>();
  const [working, setWorking] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [result, setResult] = useState<PublishedActivityResult>();
  const [discoveryError, setDiscoveryError] = useState<string>();
  const [reload, setReload] = useState(0);
  const accountKey = options.account ? `${options.account.chainId}:${options.account.safe}` : "";
  const enabled = api.publicationsAvailable();
  const operation = useRef<AbortController | undefined>(undefined);
  const matchOpened = useRef("");
  const [confirmClear, setConfirmClear] = useState(false);
  const [receiptRevision, setReceiptRevision] = useState(0);
  const [lastReference, setLastReference] = useState<PublicationReference>();
  const [verifiedMessage, setVerifiedMessage] = useState<string>();
  const [recoveryNotice, setRecoveryNotice] = useState<{ hash: string; text: string }>();
  const submittedProposal = useRef<SafeProposal | undefined>(undefined);
  const knownReferences = useRef(
    new Map<string, { proposal: PublicationReference; approvals: PublicationReference[] }>(),
  );
  const receiptBudget = useRef({ hash: "", remaining: 30 });
  function remember(record: PublishedRecord) {
    if (
      !knownReferences.current.has(record.proposal.safeTxHash) &&
      knownReferences.current.size >= 64
    ) {
      const oldest = knownReferences.current.keys().next().value;
      if (oldest !== undefined) knownReferences.current.delete(oldest);
    }
    const previous = knownReferences.current.get(record.proposal.safeTxHash);
    const refs = new Map(
      (previous?.approvals ?? []).map((reference) => [
        `${reference.transactionHash}:${reference.logIndex}`,
        reference,
      ]),
    );
    for (const reference of record.approvals)
      refs.set(`${reference.transactionHash}:${reference.logIndex}`, reference);
    knownReferences.current.set(record.proposal.safeTxHash, {
      proposal: record.proposalReference,
      approvals: [...refs.values()].slice(0, 32),
    });
  }

  useEffect(() => {
    if (!enabled) return;
    try {
      setAttempt(journal.read());
    } catch (failure) {
      setJournalWarning(
        failure instanceof Error ? failure.message : "Publication history is unavailable.",
      );
    }
  }, [enabled, journal]);
  useEffect(() => {
    setPlan(undefined);
    setError(undefined);
    operation.current?.abort();
  }, [
    accountKey,
    options.proposal?.safeTxHash,
    options.provider,
    options.wallet?.account,
    options.wallet?.chainId,
  ]);
  useEffect(() => {
    setConfiguration(undefined);
    setResult(undefined);
    if (!enabled || !options.account) return;
    const control = new AbortController();
    void api
      .publicationConfig(options.account.chainId, control.signal)
      .then((config) => {
        if (!control.signal.aborted) setConfiguration(config);
      })
      .catch(() => {
        if (!control.signal.aborted)
          setDiscoveryError("Onchain publication configuration could not be loaded.");
      });
    return () => control.abort();
  }, [enabled, accountKey]);
  useEffect(() => () => operation.current?.abort(), []);

  useEffect(() => {
    if (
      !deployment ||
      !configuration?.discoveryAvailable ||
      !options.account ||
      !options.active ||
      document.visibilityState === "hidden"
    )
      return;
    const control = new AbortController();
    const hide = () => {
      if (document.visibilityState === "hidden") control.abort();
    };
    document.addEventListener("visibilitychange", hide);
    setDiscovering(true);
    setDiscoveryError(undefined);
    void readPublicationJob(options.account, deployment, control.signal, {
      onRecord: remember,
      onUpdate: (next) => {
        if (!control.signal.aborted) setResult(next);
      },
    })
      .catch((failure) => {
        if (!control.signal.aborted)
          setDiscoveryError(
            failure instanceof Error ? failure.message : "Onchain discovery is unavailable.",
          );
      })
      .finally(() => {
        if (!control.signal.aborted) setDiscovering(false);
      });
    return () => {
      control.abort();
      document.removeEventListener("visibilitychange", hide);
      setDiscovering(false);
    };
  }, [deployment, configuration?.discoveryAvailable, accountKey, options.active, reload]);

  function context(request: PublicationRequest) {
    const snapshot = current.current;
    if (!deployment || !snapshot.wallet || !snapshot.provider)
      throw new AppError("Connect a fee-paying wallet on this network first.");
    const revision = snapshot.revision.current;
    const controller = new AbortController();
    operation.current?.abort();
    operation.current = controller;
    return {
      provider: snapshot.provider,
      wallet: snapshot.wallet,
      deployment,
      request,
      prepare: (input: PublicationRequest) => api.publicationPrepare(input, controller.signal),
      isCurrent: () =>
        !controller.signal.aborted &&
        current.current.revision.current === revision &&
        current.current.provider === snapshot.provider &&
        current.current.wallet?.account === snapshot.wallet?.account &&
        current.current.wallet?.chainId === snapshot.wallet?.chainId &&
        current.current.proposal?.safeTxHash === request.proposal.safeTxHash,
    };
  }
  async function publish(kind: "proposal" | "approval", confirmed = false) {
    const snapshot = current.current;
    if (
      !deployment ||
      !snapshot.proposal ||
      !snapshot.wallet ||
      snapshot.walletRequestOpen.current ||
      snapshot.busy ||
      journalWarning
    )
      return;
    snapshot.walletRequestOpen.current = true;
    snapshot.setWalletBusy(true);
    setWorking(true);
    setError(undefined);
    try {
      const request: PublicationRequest =
        kind === "approval"
          ? {
              kind,
              proposal: snapshot.proposal,
              payer: snapshot.wallet.account,
              signature: ownerSignatureSchema.parse(snapshot.signature),
            }
          : { kind, proposal: snapshot.proposal, payer: snapshot.wallet.account };
      const ctx = context(request);
      if (!confirmed || !plan) setPlan(await prepareBrowserPublication(ctx));
      else {
        const next = await submitBrowserPublication(
          ctx,
          plan,
          {
            read: () => journal.read(),
            write: (record) => {
              journal.write(record);
              setAttempt(record);
            },
          },
          (record) => {
            submittedProposal.current = ctx.request.proposal;
            setLastReference(undefined);
            setAttempt(record);
            setPlan(undefined);
          },
        );
        if (next.status === "changed") {
          setPlan(next.plan);
          setMessage("The publication estimate changed. Review it before confirming.");
        } else {
          setMessage(
            next.persistenceWarning ??
              "Publication submitted. Keep its hash until the receipt is checked.",
          );
          setReload((value) => value + 1);
        }
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Publication could not be prepared.");
    } finally {
      snapshot.walletRequestOpen.current = false;
      snapshot.setWalletBusy(false);
      setWorking(false);
    }
  }

  const receiptProposal =
    attempt?.status === "submitted"
      ? [
          submittedProposal.current,
          options.proposal,
          ...(result?.records.map((record) => record.proposal) ?? []),
        ].find(
          (proposal) =>
            proposal?.safeTxHash === attempt.safeTxHash &&
            proposal.chainId === attempt.chainId &&
            proposal.safe === attempt.safe,
        )
      : undefined;
  useEffect(() => {
    if (!deployment || attempt?.status !== "submitted" || !options.foreground) return;
    const submitted = attempt;
    const expected = receiptProposal;
    if (!expected) return;
    const control = new AbortController();
    if (receiptBudget.current.hash !== submitted.transactionHash)
      receiptBudget.current = { hash: submitted.transactionHash, remaining: 30 };
    const observedProposal = expected;
    async function check(): Promise<void> {
      const receipt = await readPublicationReceipt(
        {
          kind: submitted.kind,
          proposal: observedProposal,
          payer: submitted.payer,
          transactionHash: submitted.transactionHash,
          calldataHash: submitted.calldataHash,
        },
        control.signal,
        { budget: receiptBudget.current },
      );
      control.signal.throwIfAborted();
      if (receipt.status === "pending" || receipt.status === "included-not-confirmed")
        throw new AppError("Publication receipt checking did not reach an included outcome.");
      if (receipt.proposalHash !== submitted.safeTxHash || receipt.kind !== submitted.kind)
        throw new AppError("Publication receipt changed its proposal context.");
      if (receipt.status === "reverted") {
        setMessage(
          "The publication transaction reverted. Your proposal and owner approval are unchanged. Check your wallet before another attempt.",
        );
        return;
      }
      const reference = publicationReferenceSchema.parse(receipt.reference);
      if (
        reference.chainId !== submitted.chainId ||
        reference.publisher !== submitted.publisher ||
        reference.transactionHash !== submitted.transactionHash
      )
        throw new AppError("Publication receipt does not match its accepted reference.");
      setLastReference(reference);
      setVerifiedMessage("Publication included. Preparing its recovery reference.");
      let refs = knownReferences.current.get(submitted.safeTxHash);
      if (submitted.kind === "proposal")
        refs = { proposal: reference, approvals: refs?.approvals ?? [] };
      else if (refs) {
        const all = new Map(
          refs.approvals.map((entry) => [`${entry.transactionHash}:${entry.logIndex}`, entry]),
        );
        all.set(`${reference.transactionHash}:${reference.logIndex}`, reference);
        refs = { ...refs, approvals: [...all.values()].slice(0, 32) };
      }
      let archived = false;
      if (refs && configuration?.archiveAvailable) {
        knownReferences.current.set(submitted.safeTxHash, refs);
        try {
          const retainedRefs = refs;
          async function retain(remaining: number): Promise<void> {
            control.signal.throwIfAborted();
            try {
              const selection = {
                chainId: submitted.chainId,
                proposal: select(retainedRefs.proposal),
                approvals: retainedRefs.approvals.map(select),
              };
              const acknowledgement = await api.publicationRetain(selection, control.signal);
              control.signal.throwIfAborted();
              const { validatePublicationRetention } = await import("./publication-retention.js");
              await validatePublicationRetention(acknowledgement, observedProposal, retainedRefs, {
                signal: control.signal,
              });
              control.signal.throwIfAborted();
            } catch (failure) {
              if (
                remaining <= 0 ||
                !(failure instanceof AppError) ||
                !["busy", "interrupted", "rate_limited", "source_unavailable"].includes(
                  failure.code ?? "",
                )
              )
                throw failure;
              await pause(control.signal);
              return retain(remaining - 1);
            }
          }
          await retain(2);
          control.signal.throwIfAborted();
          archived = true;
        } catch {
          control.signal.throwIfAborted();
        }
      }
      const latest = journal.read();
      if (latest?.status === "submitted" && latest.transactionHash === submitted.transactionHash) {
        journal.write(undefined);
        setAttempt(undefined);
        setPlan(undefined);
        const outcomeMessage = archived
          ? "Publication included and mirrored. Other clients can discover it independently."
          : "Publication included. Its receipt reference is available; bucket mirroring could not be confirmed.";
        setMessage(outcomeMessage);
        setVerifiedMessage(outcomeMessage);
        setReload((value) => value + 1);
      }
    }
    void check().catch((failure) => {
      if (!control.signal.aborted)
        setMessage(
          failure instanceof Error
            ? failure.message
            : "The publication receipt could not be checked. Keep the accepted hash.",
        );
    });
    return () => control.abort();
  }, [
    attempt,
    deployment,
    configuration?.archiveAvailable,
    options.foreground,
    receiptProposal?.safeTxHash,
    receiptRevision,
  ]);

  async function open(record: PublishedRecord) {
    if (!deployment || !options.account || options.busy || working) return;
    const control = new AbortController();
    operation.current?.abort();
    operation.current = control;
    const scope = options.account;
    const snapshotRevision = options.revision.current;
    setWorking(true);
    setDiscoveryError(undefined);
    try {
      const approved = await readPublicationJob(
        { ...scope, proposal: select(record.proposalReference) },
        deployment,
        control.signal,
      );
      const selected =
        approved.records.find(
          (candidate) => candidate.proposal.safeTxHash === record.proposal.safeTxHash,
        ) ?? record;
      remember(selected);
      const packet = recoveryPacket.parse(
        await api.publicationRecover(
          {
            chainId: scope.chainId,
            proposal: select(selected.proposalReference),
            approvals: selected.approvals.map(select),
          },
          control.signal,
        ),
      );
      const signatures =
        packet.evidence.kind === "proposal-and-approvals"
          ? (await recoverPublishedEoaSignatures(packet.evidence.value, { signal: control.signal }))
              .signatures
          : [];
      await parsePublicationRecord(
        {
          proposal: packet.proposal,
          proposalReference: packet.references.proposal,
          approvals: packet.references.approvals,
          envelopeHash: packet.envelopeHash,
          evidence: packet.evidence,
          signatures,
        },
        deployment,
        control.signal,
      );
      const recovered = parseProposal(packet.proposal);
      if (
        recovered.safeTxHash !== record.proposal.safeTxHash ||
        recovered.safe !== scope.safe ||
        recovered.chainId !== scope.chainId
      )
        throw new AppError("Recovery does not match the selected transaction.");
      control.signal.throwIfAborted();
      if (
        current.current.revision.current !== snapshotRevision ||
        current.current.account?.safe !== scope.safe ||
        current.current.account?.chainId !== scope.chainId
      )
        throw new AppError(
          "The selected account changed. Its recovered transaction was not opened.",
        );
      if (current.current.busy)
        throw new AppError(
          "Another operation is in progress. Open the recovered transaction again when it finishes.",
        );
      setRecoveryNotice(
        approved.state === "complete"
          ? BigInt(approved.coverage.fromBlock) >
            BigInt(deployment.approvalPublisher.deploymentBlock)
            ? {
                hash: recovered.safeTxHash,
                text: "Only recent approval records were checked. Older approvals may be missing.",
              }
            : undefined
          : {
              hash: recovered.safeTxHash,
              text: "Approval discovery is incomplete. This review contains only the recovered references; missing approvals are not counted.",
            },
      );
      await current.current.onOpenEvidence(
        JSON.stringify(
          packet.evidence.kind === "proposal-and-approvals" ? packet.evidence.value : recovered,
        ),
      );
    } catch (failure) {
      if (!control.signal.aborted)
        setDiscoveryError(
          failure instanceof Error
            ? failure.message
            : "The published transaction could not be recovered.",
        );
    } finally {
      setWorking(false);
    }
  }
  useEffect(() => {
    const hash = options.transactionHash;
    if (!hash || !result || options.proposal?.safeTxHash === hash || options.busy || working)
      return;
    const record = result.records.find((item) => item.proposal.safeTxHash === hash);
    const key = `${accountKey}:${hash}`;
    if (!record || matchOpened.current === key) return;
    matchOpened.current = key;
    void open(record);
  }, [options.transactionHash, result, working, options.busy]);

  const attemptBanner =
    enabled && (attempt || journalWarning) ? (
      <section className="message" role="status" data-testid="global-publication-attempt">
        <strong>
          {attempt?.status === "submitted"
            ? "Publication submitted"
            : "Check your previous publication attempt"}
        </strong>
        {attempt?.status === "submitted" && (
          <p>
            <code>{attempt.transactionHash}</code>{" "}
            <a href={buildRoute(safeRoute(attempt, "transactions", "pending", attempt.safeTxHash))}>
              Open transaction
            </a>
          </p>
        )}
        <p>
          {journalWarning ??
            message ??
            "This is a separate publication transaction. Keep its reference; nothing is resubmitted automatically."}
        </p>
        <button
          className="text-button"
          type="button"
          disabled={working || options.busy}
          onClick={() => {
            if (current.current.walletRequestOpen.current) return;
            setConfirmClear(true);
          }}
        >
          Clear hint after checking wallet
        </button>
        {confirmClear && (
          <div role="group" aria-label="Clear publication recovery hint">
            <p>
              Check your wallet and save any accepted hash first. Clearing this hint does not cancel
              a transaction.
            </p>
            <button className="text-button" type="button" onClick={() => setConfirmClear(false)}>
              Keep hint
            </button>
            <button
              className="text-button"
              type="button"
              disabled={working}
              onClick={() => {
                if (current.current.walletRequestOpen.current) return;
                try {
                  journal.write(undefined);
                  setAttempt(undefined);
                  setJournalWarning(undefined);
                  setConfirmClear(false);
                } catch (failure) {
                  setJournalWarning(
                    failure instanceof Error
                      ? failure.message
                      : "The publication hint could not be cleared.",
                  );
                }
              }}
            >
              Confirm clear
            </button>
          </div>
        )}
      </section>
    ) : null;
  return {
    controls: options.proposal ? (
      <>
        {recoveryNotice?.hash === options.proposal.safeTxHash && (
          <p className="field-note" role="status" data-testid="publication-recovery-notice">
            {recoveryNotice.text}
          </p>
        )}
        <PublicationControls
          proposal={options.proposal}
          deployment={deployment}
          signature={options.signature}
          plan={plan}
          attempt={attempt}
          payer={options.wallet?.account}
          busy={working || options.busy}
          error={error ?? journalWarning}
          message={message}
          onPrepare={(kind) => void publish(kind)}
          onConfirm={() => plan && void publish(plan.kind, true)}
          onCancelPlan={() => setPlan(undefined)}
        />
      </>
    ) : null,
    activity: (
      <PublishedActivity
        enabled={Boolean(deployment && configuration?.discoveryAvailable)}
        busy={discovering || working}
        result={result}
        error={discoveryError}
        selectedHash={options.transactionHash}
        onOpen={(record) => void open(record)}
        onRetry={() => {
          matchOpened.current = "";
          setReload((value) => value + 1);
        }}
        onDownloadReferences={() =>
          result &&
          downloadJson(
            "safu-publication-references.json",
            result.records.map((record) => ({
              proposal: record.proposalReference,
              approvals: record.approvals,
            })),
          )
        }
      />
    ),
    attemptBanner: (
      <>
        {attemptBanner}
        {lastReference && (
          <section className="message" role="status" data-testid="verified-publication">
            <p>{verifiedMessage}</p>
            <code>{lastReference.transactionHash}</code>
            <button
              type="button"
              className="text-button"
              onClick={() => downloadJson("safu-publication-reference.json", lastReference)}
            >
              Download publication reference
            </button>
          </section>
        )}
        {attempt?.status === "submitted" && (!deployment || !receiptProposal) && (
          <p className="field-note">
            Open this transaction or import its proposal before checking its receipt.
          </p>
        )}
        {attempt?.status === "submitted" && (
          <button
            type="button"
            className="text-button"
            disabled={working || !deployment || !receiptProposal}
            onClick={() => {
              receiptBudget.current.remaining = 30;
              setReceiptRevision((value) => value + 1);
            }}
          >
            Check publication receipt
          </button>
        )}
      </>
    ),
  };
}
