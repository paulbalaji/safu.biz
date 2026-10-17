import { useDialogBackdrop } from "../use-dialog-backdrop.js";
import { useEffect, useRef, useState } from "react";
import type { ConfiguredChains } from "@safu/core";
import type { SavedSafe } from "../saved-safes.js";
import "./SafePicker.css";

export interface SafePickerProps {
  safes: readonly SavedSafe[];
  chains: ConfiguredChains["chains"];
  currentChainId: number;
  currentSafe: string;
  pendingId?: string | undefined;
  warning?: string | undefined;
  onSelect(id: string): void;
  onConfirm(id: string): void;
  onClose(): void;
}
const short = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;

export function SafePicker(props: SafePickerProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const restoreFocus = useRef(false);
  const [query, setQuery] = useState("");
  const pending = props.safes.find((entry) => entry.id === props.pendingId);
  const term = query.trim().toLowerCase();
  const networkName = (chainId: number) =>
    props.chains.find((chain) => chain.chainId === chainId)?.name ?? `Chain ${chainId}`;
  const matching = props.safes.filter(
    (saved) =>
      saved.name.toLowerCase().includes(term) ||
      networkName(saved.chainId).toLowerCase().includes(term) ||
      String(saved.chainId).includes(term) ||
      saved.safe.toLowerCase().includes(term),
  );
  useEffect(() => {
    const element = dialog.current;
    const previous = document.activeElement;
    element?.showModal();
    return () => {
      element?.close();
      if (restoreFocus.current && previous instanceof HTMLElement && previous.isConnected)
        previous.focus();
    };
  }, []);
  useEffect(() => {
    const element = dialog.current;
    if (element?.open && !element.contains(document.activeElement))
      element.querySelector<HTMLButtonElement>("button")?.focus();
  }, [props.safes, props.pendingId]);
  function cancel() {
    restoreFocus.current = true;
    props.onClose();
  }
  const backdrop = useDialogBackdrop(cancel);
  return (
    <dialog
      {...backdrop}
      ref={dialog}
      className="safe-picker"
      aria-labelledby="safe-picker-title"
      aria-describedby="safe-picker-note"
      data-testid="safe-picker"
      onCancel={(event) => {
        event.preventDefault();
        cancel();
      }}
    >
      <div className="safe-picker-heading">
        <div>
          <p className="eyebrow">SAVED IN THIS BROWSER</p>
          <h2 id="safe-picker-title">Switch Safe</h2>
        </div>
        <button
          type="button"
          className="text-button"
          data-testid="close-safe-picker"
          onClick={cancel}
          autoFocus
        >
          Close
        </button>
      </div>
      <p id="safe-picker-note">Choose an account to read its latest state.</p>
      {props.warning && (
        <p className="safe-picker-warning" role="status" data-testid="safe-picker-warning">
          {props.warning}
        </p>
      )}
      {pending ? (
        <div className="safe-picker-confirm" data-testid="safe-picker-confirm">
          <h3>Leave this collection?</h3>
          <p>
            Switching to <strong>{pending.name}</strong> clears the approvals collected here. Stay
            to download them first, or switch and clear this review.
          </p>
          <p className="safe-picker-description" data-testid="safe-picker-confirm-target">
            <small>
              {props.chains.find((chain) => chain.chainId === pending.chainId)?.name ??
                `Chain ${pending.chainId}`}
            </small>
            <code>{pending.safe}</code>
          </p>
          <div>
            <button
              className="button button-light"
              type="button"
              data-testid="stay-on-safe"
              onClick={cancel}
              autoFocus
            >
              Stay
            </button>
            <button
              className="button button-dark"
              type="button"
              data-testid="switch-safe"
              onClick={() => props.onConfirm(pending.id)}
            >
              Switch Safe
            </button>
          </div>
        </div>
      ) : props.safes.length === 0 ? (
        <p className="safe-picker-empty">
          No saved Safes. Import or manage accounts from Your Safes.
        </p>
      ) : (
        <>
          <div className="safe-picker-search">
            <label htmlFor="safe-picker-search">Search saved Safes</label>
            <div className="safe-picker-search-control">
              <input
                ref={search}
                id="safe-picker-search"
                data-testid="safe-picker-search"
                type="search"
                placeholder="Name, network or address"
                value={query}
                maxLength={128}
                onChange={(event) => setQuery(event.target.value)}
              />
              {query !== "" && (
                <button
                  type="button"
                  className="text-button"
                  data-testid="clear-safe-picker-search"
                  onClick={() => {
                    setQuery("");
                    search.current?.focus();
                  }}
                >
                  Clear search
                </button>
              )}
            </div>
          </div>
          {matching.length === 0 ? (
            <p className="safe-picker-empty" role="status" data-testid="safe-picker-no-results">
              No saved Safes match this search.
            </p>
          ) : (
            <ul className="safe-picker-list" aria-label="Saved Safe accounts" tabIndex={0}>
              {matching.map((saved) => {
                const current =
                  saved.chainId === props.currentChainId &&
                  saved.safe.toLowerCase() === props.currentSafe.toLowerCase();
                return (
                  <li key={saved.id}>
                    <button
                      type="button"
                      data-testid="safe-picker-option"
                      data-safe-id={saved.id}
                      data-chain-id={saved.chainId}
                      data-safe-address={saved.safe}
                      aria-current={current ? "true" : undefined}
                      onClick={() => {
                        restoreFocus.current = current;
                        props.onSelect(saved.id);
                      }}
                    >
                      <span className="safe-picker-description">
                        <strong>{saved.name}</strong>
                        <small>{networkName(saved.chainId)}</small>
                        <code title={saved.safe}>{short(saved.safe)}</code>
                      </span>
                      {current && <span className="safe-picker-current">Current</span>}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </dialog>
  );
}
