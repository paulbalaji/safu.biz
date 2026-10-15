import { useEffect, useRef } from "react";
import type { InstalledWallet, WalletDiscoverySnapshot } from "../wallet-providers.js";
import "./WalletChooser.css";

export function WalletChooser({
  wallets,
  warning,
  selected,
  busy,
  onSelect,
  onClose,
  onRefresh,
}: WalletDiscoverySnapshot & {
  selected?: string | undefined;
  busy: boolean;
  onSelect(wallet: InstalledWallet): void;
  onClose(): void;
  onRefresh(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    const previous = document.activeElement;
    element?.showModal();
    return () => {
      element?.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);
  return (
    <dialog
      ref={dialog}
      className="wallet-chooser"
      aria-labelledby="wallet-choice-title"
      aria-describedby="wallet-choice-disclaimer"
      data-testid="wallet-chooser"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <div className="wallet-choice-heading">
        <div>
          <p className="eyebrow">INSTALLED WALLETS</p>
          <h2 id="wallet-choice-title">Choose a wallet</h2>
        </div>
        <button
          type="button"
          className="text-button"
          data-testid="close-wallet-chooser"
          onClick={onClose}
          autoFocus
        >
          Close
        </button>
      </div>
      <p id="wallet-choice-disclaimer">
        Names are reported by wallet extensions. Safu does not verify their publishers. Choosing a
        wallet never switches its network.
      </p>
      {busy && (
        <p className="wallet-choice-warning" role="status">
          A wallet request is still open. You can select another wallet, then connect it after the
          current request finishes. Nothing is queued.
        </p>
      )}
      {warning && (
        <p className="wallet-choice-warning" role="status">
          {warning}
        </p>
      )}
      {wallets.length === 0 ? (
        <p data-testid="no-installed-wallets">
          No installed wallets announced. Open your wallet extension and refresh, or import a Safe
          by address.
        </p>
      ) : (
        <ul className="wallet-choice-list">
          {wallets.map((wallet) => (
            <li key={wallet.id}>
              <button
                type="button"
                data-testid="wallet-option"
                data-wallet-id={wallet.id}
                aria-pressed={selected === wallet.id}
                onClick={() => onSelect(wallet)}
              >
                <span className="wallet-choice-initial" aria-hidden="true">
                  {Array.from(wallet.name)[0]}
                </span>
                <span className="wallet-choice-description">
                  <strong>{wallet.name}</strong>
                  <small>
                    {wallet.kind === "legacy"
                      ? "Browser wallet without discovery metadata"
                      : wallet.rdns}
                  </small>
                </span>
                {selected === wallet.id && <span className="wallet-choice-selected">Selected</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
      <button
        type="button"
        className="text-button"
        data-testid="refresh-wallets"
        onClick={onRefresh}
      >
        Refresh wallets
      </button>
      <p className="wallet-choice-footnote">
        Only the wallet you choose receives a connection request. Wallet details stay in this page;
        no icons or wallet inventory are sent to a server.
      </p>
    </dialog>
  );
}
