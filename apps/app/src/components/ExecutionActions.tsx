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
  automatic?: boolean;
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
  automatic = false,
  onSimulate,
  onExecute,
}: ExecutionActionsProps) {
  const waiting = phase === "waiting-wallet";
  const checking = phase === "checking";
  const unavailable = busy || checking || waiting || Boolean(disabledReason);
  const needsWallet = !sender && onConnectWallet !== undefined;
  const executionChecked = phase === "checked" && canExecute;

  return (
    <section
      className="execution-actions"
      data-testid="execution-actions"
      aria-labelledby="execution-heading"
      aria-busy={busy || checking || waiting}
    >
      <div className="execution-heading">
        <div>
          <p className="eyebrow">SUBMIT TRANSACTION</p>
          <h2 id="execution-heading">Execute with collected approvals</h2>
        </div>
        <span className="execution-step">
          {automatic ? "Automatic checks" : "Check, then submit"}
        </span>
      </div>
      <p className="execution-description">
        {automatic
          ? "Safu checks execution when the approvals and fee-paying wallet are ready. Review the result before asking your wallet to submit."
          : "Check the exact transaction before asking your wallet to submit it. Owner approvals and transaction submission are separate actions."}
      </p>
      {sender && (
        <dl className="execution-sender">
          <div>
            <dt>From wallet / network fee payer</dt>
            <dd>
              <code>{sender}</code>
            </dd>
          </div>
        </dl>
      )}
      {sender && ownerInSnapshot === false && (
        <p className="execution-description" data-testid="execution-payer-role">
          This wallet pays network fees. It does not need to be a Safe owner.
        </p>
      )}
      {simulation && (
        <div className="simulation-summary" data-testid="simulation-summary">
          <p className="simulation-result">
            <Icon name="check" /> Simulation passed at block {simulation.blockNumber}
          </p>
          <dl>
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
              <dd>{simulation.gas} gas units</dd>
            </div>
            <div>
              <dt>Gas price</dt>
              <dd>{simulation.gasPrice} wei per gas</dd>
            </div>
          </dl>
          <p>
            These are the conditions checked by the simulation. State and fees can change before
            inclusion; this result does not guarantee execution. Review the network fee in your
            wallet.
          </p>
        </div>
      )}
      {disabledReason && <p className="execution-refusal">{disabledReason}</p>}
      {automatic && (
        <p className="execution-description" role="status" data-testid="automatic-execution-status">
          {checking
            ? "Checking execution…"
            : error
              ? "Checks stopped. You can retry when ready."
              : executionChecked
                ? "Execution checked. Review the result, then choose Execute with wallet."
                : "Execution will be checked when the approvals and fee-paying wallet are ready."}
        </p>
      )}
      {error && (
        <p className="message error" role="alert" data-testid="execution-error">
          {error}
        </p>
      )}
      {onConnectWallet && (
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
      )}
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
      <p className="execution-network-note">
        Importing approval files stays in this browser. Simulation sends this proposal and its
        packed approvals to Safu’s read service and configured RPC. The outer wallet transaction
        sends zero native value to the Safe; the account’s signed transfer value is shown in the
        transaction fields above.
      </p>
    </section>
  );
}
