import { useEffect, useState } from "react";
import { Icon } from "../Icon.js";
import "./ExecutionActions.css";

export interface ExecutionActionsProps {
  phase: "idle" | "checking" | "checked" | "waiting-wallet";
  disabledReason?: string | undefined;
  error?: string | undefined;
  sender?: string | undefined;
  ownerInSnapshot?: boolean | undefined;
  onConnectWallet?: (() => void) | undefined;
  simulation?:
    | {
        blockNumber: string;
        blockHash: string;
        gas: string;
        gasPrice: string;
        sender: string;
      }
    | undefined;
  canExecute: boolean;
  busy: boolean;
  deferred: boolean;
  automatic?: boolean;
  compact?: boolean | undefined;
  onSimulate: () => void;
  onExecute: () => void;
}

export function ExecutionActions({
  phase,
  disabledReason,
  error,
  sender,
  ownerInSnapshot,
  onConnectWallet,
  simulation,
  canExecute,
  busy,
  deferred,
  automatic = false,
  compact = false,
  onSimulate,
  onExecute,
}: ExecutionActionsProps) {
  const waiting = phase === "waiting-wallet";
  const checking = phase === "checking";
  const unavailable = busy || checking || waiting || Boolean(disabledReason);
  const needsWallet = !sender && onConnectWallet !== undefined;
  const checked = phase === "checked";
  const executionChecked = phase === "checked" && canExecute;
  const material =
    checking || waiting || checked || error !== undefined || simulation !== undefined;
  const showAutomaticStatus =
    automatic &&
    (!deferred || material) &&
    (!needsWallet || checking || error !== undefined || executionChecked);
  const quietDeferred = compact && deferred && !material && !busy;
  const autoOpenDetails = material || (!deferred && !needsWallet);
  const [detailsOpen, setDetailsOpen] = useState(autoOpenDetails);

  useEffect(() => {
    if (autoOpenDetails) setDetailsOpen(true);
  }, [autoOpenDetails]);

  const connectionAction = onConnectWallet ? (
    <button
      className={
        needsWallet ? "button button-dark execution-connect" : "text-button execution-connect"
      }
      data-testid="execution-connect-wallet"
      type="button"
      onClick={(event) => {
        event.currentTarget.focus();
        onConnectWallet();
      }}
      disabled={busy || checking || waiting}
    >
      {needsWallet ? "Connect wallet for fees" : "Change wallet"}
      {needsWallet && <Icon name="arrowUpRight" />}
    </button>
  ) : null;

  const foregroundDecision = compact && (!deferred || material);
  const payerIdentity = sender ? (
    <dl className="facts execution-sender">
      <div>
        <dt>From wallet / network fee payer</dt>
        <dd>
          <code>{sender}</code>
        </dd>
      </div>
    </dl>
  ) : null;
  const simulationResult = simulation ? (
    <p className="simulation-result">
      <span className="badge badge-positive">
        <Icon name="check" size={14} /> Simulation passed
      </span>{" "}
      <span>At block {simulation.blockNumber}</span>
    </p>
  ) : null;
  const simulationNotice = simulation ? (
    <p className="execution-description" data-testid="simulation-non-guarantee">
      These are the conditions checked by the simulation. State and fees can change before
      inclusion; this result does not guarantee execution. Review the network fee in your wallet.
    </p>
  ) : null;
  const executionButtons = (
    <div className="execution-buttons" hidden={needsWallet}>
      <button
        type="button"
        className={`button ${automatic || executionChecked ? "button-light" : "button-dark"}`}
        data-testid="simulate-execution"
        disabled={unavailable}
        onClick={onSimulate}
      >
        <Icon name="refresh" />
        {checking
          ? "Checking execution…"
          : automatic
            ? error
              ? "Retry execution check"
              : "Check again"
            : "Simulate execution"}
      </button>
      <button
        type="button"
        className={`button ${automatic || executionChecked ? "button-dark" : "button-light"}`}
        data-testid="execute-transaction"
        disabled={unavailable || !canExecute || phase !== "checked"}
        onClick={onExecute}
      >
        {waiting ? "Waiting for wallet…" : "Execute with wallet"}
        <Icon name="arrowUpRight" />
      </button>
    </div>
  );

  return (
    <section
      className={`execution-actions panel${compact ? " execution-actions-compact" : ""}${quietDeferred ? " execution-actions-deferred" : ""}`}
      data-testid="execution-actions"
      aria-labelledby="execution-heading"
      aria-busy={busy || checking || waiting}
    >
      <div className={`execution-heading${compact ? " sr-only" : ""}`}>
        <h2 id="execution-heading">Execute with collected approvals</h2>
        {!compact && (
          <span className="execution-step">
            {automatic ? "Automatic checks" : "Check, then submit"}
          </span>
        )}
      </div>
      {sender && ownerInSnapshot === false && (
        <p className="execution-description" data-testid="execution-payer-role">
          This wallet pays network fees. It does not need to be a Safe owner.
        </p>
      )}
      {disabledReason && !quietDeferred && <p className="execution-refusal">{disabledReason}</p>}
      {showAutomaticStatus && (
        <p className="execution-description" role="status" data-testid="automatic-execution-status">
          {checking
            ? "Checking execution…"
            : error
              ? "Checks stopped. You can retry when ready."
              : executionChecked
                ? "Execution checked."
                : "Execution will be checked when the approvals and fee-paying wallet are ready."}
        </p>
      )}
      {error && (
        <p className="message error" role="alert" data-testid="execution-error">
          {error}
        </p>
      )}
      {needsWallet && connectionAction}
      <div
        className="execution-content"
        data-testid={simulation ? "simulation-summary" : undefined}
      >
        {foregroundDecision && (
          <div className="execution-decision">
            {simulationResult}
            {sender && (
              <div className="execution-payer">
                {payerIdentity}
                {!needsWallet && connectionAction}
              </div>
            )}
            {executionButtons}
            {simulationNotice}
          </div>
        )}
        <details
          className="disclosure execution-details"
          data-testid="execution-details"
          open={detailsOpen}
          onToggle={(event) => setDetailsOpen(event.currentTarget.open)}
        >
          <summary data-testid="execution-details-summary">
            {quietDeferred
              ? "Execution after owner approvals"
              : deferred && !material
                ? "Available after the checks above pass."
                : "Execution details"}
          </summary>
          <div className="execution-details-body">
            {quietDeferred && (
              <>
                <p className="execution-description">
                  Owner approvals and transaction submission are separate actions. Execution still
                  requires its own checks and wallet submission.
                </p>
                {disabledReason && <p className="execution-refusal">{disabledReason}</p>}
              </>
            )}
            {!automatic && (
              <p className="execution-description">
                Check the exact transaction before asking your wallet to submit it. Owner approvals
                and transaction submission are separate actions.
              </p>
            )}
            {!foregroundDecision && payerIdentity}
            {simulation && (
              <div className="simulation-summary">
                {!foregroundDecision && simulationResult}
                <dl className="facts">
                  <div>
                    <dt>Executor</dt>
                    <dd>
                      <code>{simulation.sender}</code>
                    </dd>
                  </div>
                  <div>
                    <dt>Block hash</dt>
                    <dd>
                      <code>{simulation.blockHash}</code>
                    </dd>
                  </div>
                  <div>
                    <dt>Gas limit</dt>
                    <dd>
                      <code>{simulation.gas}</code> gas units
                    </dd>
                  </div>
                  <div>
                    <dt>Gas price</dt>
                    <dd>
                      <code>{simulation.gasPrice}</code> wei per gas
                    </dd>
                  </div>
                </dl>
                {!foregroundDecision && simulationNotice}
              </div>
            )}
            {!foregroundDecision && !needsWallet && connectionAction}
            {!foregroundDecision && executionButtons}
            <p className="execution-network-note">
              Approval files stay in this browser. Simulation shares the proposal and approvals with
              Safu’s read service and RPC. Your wallet submits zero native value to the Safe; the
              signed transfer value remains in the transaction fields above.
            </p>
          </div>
        </details>
      </div>
    </section>
  );
}
