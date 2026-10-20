import { useEffect, useRef } from "react";
import type { InstalledWallet, WalletDiscoverySnapshot } from "../wallet-providers.js";
import { useDialogBackdrop } from "../use-dialog-backdrop.js";
import { Icon } from "../Icon.js";
import { WalletLogo } from "./WalletLogo.js";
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
  const backdrop = useDialogBackdrop(onClose);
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
      className="dialog wallet-chooser"
      aria-labelledby="wallet-choice-title"
      aria-describedby="wallet-choice-disclaimer"
      data-testid="wallet-chooser"
      {...backdrop}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <div className="dialog-header">
        <div>
          <p className="eyebrow">INSTALLED WALLETS</p>
          <h2 id="wallet-choice-title">Choose a wallet</h2>
        </div>
        <button
          type="button"
          className="dialog-close"
          data-testid="close-wallet-chooser"
          aria-label="Close wallet chooser"
          onClick={onClose}
          autoFocus
        >
          <Icon name="close" size={18} />
        </button>
      </div>
      <div className="dialog-body">
        <p id="wallet-choice-disclaimer">
          Wallet names and identities are supplied by extensions. Logos are visual hints, not
          verification by Safu.
        </p>
        {(busy || warning) && (
          <div className="wallet-choice-status">
            {busy && (
              <p role="status">
                A wallet request is still open. You can select another wallet, then connect it after
                the current request finishes. Nothing is queued.
              </p>
            )}
            {warning && <p role="status">{warning}</p>}
          </div>
        )}
        {wallets.length === 0 ? (
          <p className="empty-state" data-testid="no-installed-wallets">
            No installed wallets announced. Open your wallet extension and refresh, or import a Safe
            by address.
          </p>
        ) : (
          <ul className="option-list">
            {wallets.map((wallet) => (
              <li key={wallet.id}>
                <button
                  type="button"
                  className="option-row"
                  data-testid="wallet-option"
                  data-wallet-id={wallet.id}
                  aria-pressed={selected === wallet.id}
                  onClick={() => onSelect(wallet)}
                >
                  <WalletLogo kind={wallet.kind} rdns={wallet.rdns} />
                  <span>
                    <strong>{wallet.name}</strong>
                    <small>
                      {wallet.kind === "legacy"
                        ? "Browser wallet without discovery metadata"
                        : wallet.rdns}
                    </small>
                  </span>
                  {selected === wallet.id && <span className="badge">Selected</span>}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="dialog-footer">
        <p>Only the wallet you choose receives a connection request.</p>
        <button
          type="button"
          className="text-button"
          data-testid="refresh-wallets"
          onClick={onRefresh}
        >
          <Icon name="refresh" />
          Refresh wallets
        </button>
      </div>
    </dialog>
  );
}
