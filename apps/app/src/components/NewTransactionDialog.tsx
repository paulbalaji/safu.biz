import { useDialogBackdrop } from "../use-dialog-backdrop.js";
import { useEffect, useRef } from "react";
import { Icon } from "../Icon.js";

export type TransactionAction = "send" | "batch" | "builder" | "contract" | "import";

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
      category: "create",
      icon: "arrowUpRight",
      title: "Send tokens",
      detail: "Send an asset to another address.",
      id: "new-send-tokens",
    },
    {
      action: "contract",
      category: "create",
      icon: "device",
      title: "Contract interaction",
      detail: "Choose a function and enter its arguments.",
      id: "interact-with-contract",
    },
    {
      action: "batch",
      category: "create",
      icon: "grid",
      title: "Batch transaction",
      detail: "Order payments and contract calls in one transaction.",
      id: "create-native-batch",
    },
    {
      action: "builder",
      category: "open",
      icon: "import",
      title: "Import Safe JSON",
      detail: "Open a Safe Transaction Builder file, or paste its JSON.",
      id: "import-safe-json",
    },
    {
      action: "import",
      category: "open",
      icon: "import",
      title: "Open transaction",
      detail: "Open a proposal file or recovery reference.",
      id: "import-proposal-action",
    },
  ] as const;
  const groups = [
    { id: "create", title: "Create" },
    { id: "open", title: "Open existing" },
  ] as const;
  const backdrop = useDialogBackdrop(close);
  return (
    <dialog
      {...backdrop}
      ref={dialog}
      className="dialog new-transaction-dialog"
      data-testid="new-transaction-dialog"
      aria-labelledby="new-transaction-heading"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <div className="dialog-header">
        <div>
          <p className="eyebrow">{accountName}</p>
          <h2 id="new-transaction-heading">New transaction</h2>
        </div>
        <button
          type="button"
          className="dialog-close"
          aria-label="Close new transaction"
          onClick={close}
        >
          <Icon name="close" size={18} />
        </button>
      </div>
      <div className="dialog-body">
        {groups.map((group) => (
          <section
            key={group.id}
            className={`transaction-choices transaction-choices-${group.id}`}
            aria-labelledby={`transaction-choices-${group.id}`}
          >
            <h3 id={`transaction-choices-${group.id}`}>{group.title}</h3>
            <ul className="option-list">
              {choices
                .filter((choice) => choice.category === group.id)
                .map((choice) => (
                  <li key={choice.action}>
                    <button
                      type="button"
                      className="option-row"
                      data-testid={choice.id}
                      ref={choice.action === "send" ? firstChoice : undefined}
                      onClick={() => onChoose(choice.action)}
                    >
                      <span className="option-icon">
                        <Icon name={choice.icon} size={18} />
                      </span>
                      <span>
                        <strong>{choice.title}</strong>
                        <small>{choice.detail}</small>
                      </span>
                      <Icon name="arrowRight" />
                    </button>
                  </li>
                ))}
            </ul>
          </section>
        ))}
      </div>
    </dialog>
  );
}
