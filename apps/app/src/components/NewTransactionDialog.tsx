import { useDialogBackdrop } from "../use-dialog-backdrop.js";
import { useEffect, useRef } from "react";
import { Icon } from "../Icon.js";

export type TransactionAction = "send" | "batch" | "contract" | "import";

export function NewTransactionDialog({
  accountName,
  onChoose,
  onClose,
}: {
  accountName: string;
  onChoose(action: TransactionAction): void;
  onClose(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const restoreFocus = useRef(false);
  const firstChoice = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    const element = dialog.current;
    element?.showModal();
    firstChoice.current?.focus();
    return () => {
      element?.close();
      if (restoreFocus.current && previous instanceof HTMLElement && previous.isConnected)
        previous.focus();
    };
  }, []);
  function close() {
    restoreFocus.current = true;
    onClose();
  }
  const choices = [
    {
      action: "send",
      icon: "arrowUpRight",
      title: "Send tokens",
      detail: "Send an asset to another address.",
      id: "new-send-tokens",
    },
    {
      action: "contract",
      icon: "device",
      title: "Contract interaction",
      detail: "Choose a function and enter its arguments.",
      id: "interact-with-contract",
    },
    {
      action: "batch",
      icon: "grid",
      title: "Batch transaction",
      detail: "Order payments and contract calls in one transaction.",
      id: "create-native-batch",
    },
    {
      action: "import",
      icon: "import",
      title: "Open transaction",
      detail: "Open a proposal file or recovery reference.",
      id: "import-proposal-action",
    },
  ] as const;
  const backdrop = useDialogBackdrop(close);
  return (
    <dialog
      {...backdrop}
      ref={dialog}
      className="new-transaction-dialog"
      data-testid="new-transaction-dialog"
      aria-labelledby="new-transaction-heading"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <div className="transaction-dialog-heading">
        <div>
          <p className="eyebrow">{accountName}</p>
          <h2 id="new-transaction-heading">New transaction</h2>
        </div>
        <button
          type="button"
          className="icon-button"
          aria-label="Close new transaction"
          onClick={close}
        >
          <span aria-hidden="true">×</span>
        </button>
      </div>
      <div className="transaction-choices">
        {choices.map((choice) => (
          <button
            key={choice.action}
            type="button"
            className="transaction-choice"
            data-testid={choice.id}
            ref={choice.action === "send" ? firstChoice : undefined}
            onClick={() => onChoose(choice.action)}
          >
            <span className="transaction-choice-icon">
              <Icon name={choice.icon} size={22} />
            </span>
            <span>
              <strong>{choice.title}</strong>
              <small>{choice.detail}</small>
            </span>
            <Icon name="arrowRight" />
          </button>
        ))}
      </div>
    </dialog>
  );
}
