import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ConfiguredChains } from "@safu/core";
import type { SavedSafe } from "../saved-safes.js";
import { Icon } from "../Icon.js";
import { AccountIcon } from "./AccountIcon.js";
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
  const panel = useRef<HTMLDivElement>(null);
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
  useLayoutEffect(() => {
    const element = panel.current;
    if (!element) return;
    const previous = document.activeElement;
    const invoker = previous instanceof HTMLButtonElement ? previous : undefined;
    function closeFromInvoker(event: MouseEvent) {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
        return;
      event.stopPropagation();
      cancel();
    }
    function dismissed(event: ToggleEvent) {
      if (event.newState === "closed") cancel();
    }
    function position() {
      if (!element) return;
      // Pointer activation need not focus a button in Safari. A removed row can
      // also leave the document body focused, so its bounds are not an anchor.
      const bounds =
        previous instanceof HTMLElement &&
        previous.isConnected &&
        previous !== document.body &&
        previous !== document.documentElement
          ? previous.getBoundingClientRect()
          : undefined;
      const margin = 12;
      const width = Math.min(360, window.innerWidth - margin * 2);
      const availableHeight = Math.max(0, window.innerHeight - margin * 2);
      const viewportBottom = window.innerHeight - margin;
      const anchorTop = Math.max(margin, Math.min(bounds?.top ?? margin, viewportBottom));
      const anchorBottom = Math.max(margin, Math.min(bounds?.bottom ?? margin, viewportBottom));
      const left = Math.max(
        margin,
        Math.min(bounds?.left ?? margin, window.innerWidth - width - margin),
      );
      const below = Math.min(anchorBottom + 6, viewportBottom);
      const belowRoom = Math.max(0, window.innerHeight - below - margin);
      const aboveRoom = Math.max(0, anchorTop - margin - 6);
      const opensAbove = belowRoom < 220 && aboveRoom > belowRoom;
      // A large/offscreen focus target may span both viewport edges. Prefer a
      // usable scrolling picker over an anchored panel with no visible content.
      const useViewport = Math.max(aboveRoom, belowRoom) < Math.min(220, availableHeight);
      element.style.width = `${width}px`;
      element.style.left = `${left}px`;
      element.style.top = useViewport ? `${margin}px` : opensAbove ? "auto" : `${below}px`;
      element.style.bottom =
        opensAbove && !useViewport ? `${window.innerHeight - anchorTop + 6}px` : "auto";
      element.style.maxHeight = `${useViewport ? availableHeight : opensAbove ? aboveRoom : belowRoom}px`;
    }
    position();
    element.addEventListener("toggle", dismissed);
    element.showPopover(invoker ? { source: invoker } : undefined);
    invoker?.addEventListener("click", closeFromInvoker);
    search.current?.focus();
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
      element.removeEventListener("toggle", dismissed);
      invoker?.removeEventListener("click", closeFromInvoker);
      element.hidePopover();
      if (restoreFocus.current && previous instanceof HTMLElement && previous.isConnected)
        previous.focus();
    };
  }, []);
  useEffect(() => {
    const element = panel.current;
    if (element?.matches(":popover-open") && !element.contains(document.activeElement))
      element.querySelector<HTMLButtonElement>("button")?.focus();
  }, [props.safes, props.pendingId]);
  function cancel() {
    restoreFocus.current = true;
    props.onClose();
  }
  return (
    <div
      ref={panel}
      id="safe-picker-popover"
      popover="auto"
      role="dialog"
      className="safe-picker"
      aria-labelledby="safe-picker-title"
      data-testid="safe-picker"
    >
      <div className="dialog-header">
        <h2 id="safe-picker-title">Switch Safe</h2>
        <button
          type="button"
          className="dialog-close"
          data-testid="close-safe-picker"
          aria-label="Close Safe picker"
          onClick={cancel}
          autoFocus
        >
          <Icon name="close" size={18} />
        </button>
      </div>
      <div className="dialog-body">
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
            <span className="safe-picker-target" data-testid="safe-picker-confirm-target">
              <AccountIcon
                className="safe-icon small"
                chainId={pending.chainId}
                safe={pending.safe}
              />
              <span>
                <small>
                  {props.chains.find((chain) => chain.chainId === pending.chainId)?.name ??
                    `Chain ${pending.chainId}`}
                </small>
                <code>{pending.safe}</code>
              </span>
            </span>
            <div className="safe-picker-confirm-actions">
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
          <p className="empty-state">No saved Safes. Import or manage accounts from Your Safes.</p>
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
              <p className="empty-state" role="status" data-testid="safe-picker-no-results">
                No saved Safes match this search.
              </p>
            ) : (
              <ul
                className="option-list safe-picker-list"
                aria-label="Saved Safe accounts"
                tabIndex={0}
              >
                {matching.map((saved) => {
                  const current =
                    saved.chainId === props.currentChainId &&
                    saved.safe.toLowerCase() === props.currentSafe.toLowerCase();
                  return (
                    <li key={saved.id}>
                      <button
                        type="button"
                        className="option-row"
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
                        <AccountIcon
                          className="safe-icon small"
                          chainId={saved.chainId}
                          safe={saved.safe}
                        />
                        <span>
                          <strong>{saved.name}</strong>
                          <small>
                            {networkName(saved.chainId)} ·{" "}
                            <code title={saved.safe}>{short(saved.safe)}</code>
                          </small>
                        </span>
                        {current && <span className="badge">Current</span>}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )}
      </div>
    </div>
  );
}
