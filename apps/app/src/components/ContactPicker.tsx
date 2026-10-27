import { useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { useContacts } from "../contacts-context.js";
import { useDialogBackdrop } from "../use-dialog-backdrop.js";
import { Icon } from "../Icon.js";
import "./Contacts.css";

export function ContactPickerButton({
  chainId,
  networkName,
  disabled = false,
  onSelect,
  testId,
}: {
  chainId: number;
  networkName?: string | undefined;
  disabled?: boolean;
  onSelect(address: string): void;
  testId: string;
}) {
  const [openForChain, setOpenForChain] = useState<number>();
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const open = openForChain === chainId && !disabled;
  useEffect(() => {
    if (disabled || openForChain !== chainId) setOpenForChain(undefined);
  }, [chainId, disabled, openForChain]);
  return (
    <>
      <button
        key={chainId}
        ref={trigger}
        type="button"
        className="button button-light contact-picker-button"
        data-testid={testId}
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? `${id}-dialog` : undefined}
        onClick={() => setOpenForChain(chainId)}
      >
        Choose contact
      </button>
      {open && (
        <ContactPicker
          id={id}
          chainId={chainId}
          networkName={networkName}
          trigger={trigger}
          onClose={() => setOpenForChain(undefined)}
          onSelect={(address) => {
            if (!open || !trigger.current?.isConnected || trigger.current.disabled) return;
            onSelect(address);
            setOpenForChain(undefined);
          }}
        />
      )}
    </>
  );
}

function ContactPicker({
  id,
  chainId,
  networkName,
  trigger,
  onClose,
  onSelect,
}: {
  id: string;
  chainId: number;
  networkName?: string | undefined;
  trigger: RefObject<HTMLButtonElement | null>;
  onClose(): void;
  onSelect(address: string): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const restoreFocus = useRef(false);
  const [query, setQuery] = useState("");
  const contacts = useContacts().forChain(chainId);
  const term = query.trim().toLowerCase();
  const matching = contacts.filter(
    (contact) =>
      contact.name.toLowerCase().includes(term) || contact.address.toLowerCase().includes(term),
  );
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    search.current?.focus();
    return () => {
      element?.close();
      if (restoreFocus.current && trigger.current?.isConnected && !trigger.current.disabled)
        trigger.current.focus();
    };
  }, [trigger]);
  function close() {
    restoreFocus.current = true;
    onClose();
  }
  function select(address: string) {
    if (
      !trigger.current?.isConnected ||
      trigger.current.disabled ||
      !contacts.some((contact) => contact.address === address)
    )
      return;
    restoreFocus.current = true;
    onSelect(address);
  }
  function navigate(event: KeyboardEvent<HTMLDialogElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.target === search.current && event.key === "Enter") {
      event.preventDefault();
      list.current?.querySelector<HTMLButtonElement>("button")?.focus();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    if (event.target === search.current && !event.key.startsWith("Arrow")) return;
    const buttons = Array.from(list.current?.querySelectorAll<HTMLButtonElement>("button") ?? []);
    if (!buttons.length) return;
    const current = document.activeElement;
    const index = current instanceof HTMLButtonElement ? buttons.indexOf(current) : -1;
    if (event.target !== search.current && index < 0) return;
    event.preventDefault();
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? buttons.length - 1
          : event.key === "ArrowDown"
            ? (index + 1) % buttons.length
            : index <= 0
              ? buttons.length - 1
              : index - 1;
    buttons[next]?.focus();
  }
  const backdrop = useDialogBackdrop(close);
  return (
    <dialog
      {...backdrop}
      ref={dialog}
      id={`${id}-dialog`}
      className="dialog contact-picker"
      data-testid="contact-picker"
      aria-labelledby={`${id}-heading`}
      onKeyDown={navigate}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <div className="dialog-header">
        <h2 id={`${id}-heading`}>Choose contact</h2>
        <button
          type="button"
          className="dialog-close"
          aria-label="Close contact picker"
          onClick={close}
        >
          <Icon name="close" size={18} />
        </button>
      </div>
      <div className="dialog-body">
        <p>
          {networkName ?? `Chain ${chainId}`} · Chain {chainId}
        </p>
        <div className="field">
          <label htmlFor={`${id}-search`}>Search contacts</label>
          <input
            ref={search}
            id={`${id}-search`}
            data-testid="contact-picker-search"
            type="search"
            value={query}
            maxLength={128}
            placeholder="Name or address"
            autoComplete="off"
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        {contacts.length === 0 ? (
          <p className="empty-state" data-testid="contact-picker-empty">
            No contacts on this chain. Add them from the Contacts account page, or enter an address
            manually.
          </p>
        ) : matching.length === 0 ? (
          <p className="empty-state" role="status">
            No contacts match this search.
          </p>
        ) : (
          <ul ref={list} className="option-list" aria-label="Matching contacts">
            {matching.map((contact) => (
              <li key={contact.address}>
                <button
                  type="button"
                  className="option-row"
                  data-testid="contact-picker-option"
                  onClick={() => select(contact.address)}
                >
                  <span className="option-icon">
                    <Icon name="contacts" size={18} />
                  </span>
                  <span>
                    <strong>{contact.name}</strong>
                    <small>
                      <code>{contact.address}</code>
                    </small>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </dialog>
  );
}
