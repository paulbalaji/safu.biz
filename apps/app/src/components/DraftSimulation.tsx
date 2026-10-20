import { useEffect, useRef, useState } from "react";
import {
  interpretStandardRevert,
  validateDraftSimulationResult,
  type DraftSimulationResult,
  type SafeProposal,
} from "@safu/core";
import { type Address } from "viem";
import { api, AppError } from "../api.js";
import { Icon } from "../Icon.js";
import "./DraftSimulation.css";

interface Props {
  proposal: SafeProposal;
  owners: readonly Address[];
  currentNonce: string;
  busy: boolean;
  secondary?: boolean;
}

/** Advisory preview state is intentionally local and never passed to execution controls. */
export function DraftSimulation({
  proposal,
  owners,
  currentNonce,
  busy,
  secondary = false,
}: Props) {
  const [expanded, setExpanded] = useState(!secondary);
  const [sender, setSender] = useState(owners[0]);
  const queued = BigInt(proposal.transaction.nonce) > BigInt(currentNonce);
  const stale = BigInt(proposal.transaction.nonce) < BigInt(currentNonce);
  const [allowQueued, setAllowQueued] = useState(false);
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<DraftSimulationResult>();
  const [error, setError] = useState<string>();
  const active = useRef<AbortController | undefined>(undefined);
  const revert =
    result?.outcome === "reverted" ? interpretStandardRevert(result.returnData) : undefined;

  useEffect(() => {
    const cancel = () => {
      active.current?.abort();
      active.current = undefined;
      setPending(false);
    };
    const hidden = () => {
      if (document.visibilityState === "hidden") cancel();
    };
    document.addEventListener("visibilitychange", hidden);
    return () => {
      cancel();
      document.removeEventListener("visibilitychange", hidden);
    };
  }, []);

  async function run() {
    if (busy || active.current || !sender || stale || (queued && !allowQueued)) return;
    const controller = new AbortController();
    const deadline = AbortSignal.timeout(25_000);
    const signal = AbortSignal.any([controller.signal, deadline]);
    active.current = controller;
    setPending(true);
    setError(undefined);
    setResult(undefined);
    try {
      const preview = await api.simulateDraft(
        { proposal, sender, assumeQueuedNonce: queued && allowQueued },
        signal,
      );
      if (controller.signal.aborted || active.current !== controller) return;
      signal.throwIfAborted();
      try {
        validateDraftSimulationResult(
          { proposal, sender, assumeQueuedNonce: queued && allowQueued },
          preview,
        );
      } catch {
        throw new AppError("The preview did not match this transaction. Try again.");
      }
      setResult(preview);
    } catch (cause) {
      if (!controller.signal.aborted && active.current === controller)
        setError(
          deadline.aborted
            ? "Draft preview timed out. Try again."
            : cause instanceof AppError
              ? cause.message
              : "Draft preview could not be completed.",
        );
    } finally {
      if (active.current === controller) {
        active.current = undefined;
        setPending(false);
      }
    }
  }

  return (
    <section className="draft-simulation" data-testid="draft-simulation" aria-busy={pending}>
      <details
        className="disclosure draft-preview-options"
        data-testid="draft-preview-options"
        open={!secondary || expanded}
        onToggle={(event) => setExpanded(event.currentTarget.open)}
      >
        <summary hidden={!secondary}>Draft preview (optional)</summary>
        <div className="draft-simulation-heading">
          <h2>Draft preview</h2>
          <button
            className="button button-light"
            type="button"
            onClick={() => void run()}
            disabled={busy || pending || !sender || stale || (queued && !allowQueued)}
          >
            {pending ? "Simulating…" : result ? "Simulate again" : "Simulate draft"}
          </button>
        </div>
        <p>Preview with hypothetical approval. Actual owner approvals are still required.</p>
        <label className="draft-owner">
          Simulated owner
          <span className="draft-owner-control">
            <select
              value={sender ?? ""}
              disabled={busy || pending}
              onChange={(event) => {
                const selected = owners.find((owner) => owner === event.target.value);
                if (selected) {
                  setSender(selected);
                  setResult(undefined);
                  setError(undefined);
                }
              }}
            >
              {owners.map((owner) => (
                <option key={owner} value={owner}>
                  {owner.slice(0, 8)}…{owner.slice(-6)}
                </option>
              ))}
            </select>
            <Icon name="chevronDown" size={16} />
          </span>
        </label>
        {queued && (
          <label className="draft-queued-assumption">
            <input
              type="checkbox"
              checked={allowQueued}
              disabled={pending || busy}
              onChange={(event) => {
                setAllowQueued(event.target.checked);
                setResult(undefined);
              }}
            />
            Assume queued nonce; earlier transactions are not applied
          </label>
        )}
      </details>
      {pending && <p role="status">Draft preview in progress…</p>}
      {stale && <p>This transaction’s nonce has already been consumed.</p>}
      {error && (
        <p role="alert" className="message error">
          {error}
        </p>
      )}
      {result && (
        <div className="draft-simulation-result" data-testid="draft-simulation-result">
          <p className="draft-simulation-status">
            <strong
              className={`badge ${result.outcome === "success" ? "badge-positive" : "badge-danger"}`}
            >
              {result.outcome === "success"
                ? "Draft simulation passed"
                : result.outcome === "safe-failure"
                  ? "Safe returned failure"
                  : "Draft simulation reverted"}
            </strong>
            <span>At block {result.blockNumber} · asset effects unavailable</span>
          </p>
          <details className="disclosure">
            <summary>Assumptions and block</summary>
            <ul>
              {result.assumptions.map((assumption) => (
                <li key={assumption}>{assumption}</li>
              ))}
            </ul>
            <dl className="facts">
              <div>
                <dt>Simulated owner</dt>
                <dd>
                  <code>{result.sender}</code>
                </dd>
              </div>
              <div>
                <dt>Block hash</dt>
                <dd>
                  <code>{result.blockHash}</code>
                </dd>
              </div>
            </dl>
            <p>
              Installed guards remain active. This preview does not establish execution readiness.
            </p>
            {revert?.kind === "error" && (
              <p data-testid="draft-revert-interpretation">
                Standard Error(string) <code dir="ltr">{JSON.stringify(revert.message)}</code>
              </p>
            )}
            {revert?.kind === "panic" && (
              <p data-testid="draft-revert-interpretation">
                Solidity panic <code>0x{revert.code.toString(16)}</code>
                {revert.description === undefined ? "" : ` · ${revert.description}`}
              </p>
            )}
            {result.returnData !== "0x" && result.outcome !== "success" && (
              <p>
                Returned bytes <code>{result.returnData}</code>
              </p>
            )}
          </details>
        </div>
      )}
    </section>
  );
}
