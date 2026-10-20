import { useEffect, useRef, useState, type RefObject } from "react";
import { useContacts } from "../contacts-context.js";
import { useDialogBackdrop } from "../use-dialog-backdrop.js";
import { Icon } from "../Icon.js";
import "./Contacts.css";

const MAX_RESULTS = 8;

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
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="button button-light contact-picker-button"
        data-testid={testId}
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        Choose contact
      </button>
      {open && (
        <ContactPicker
          chainId={chainId}
          networkName={networkName}
          trigger={trigger}
          onClose={() => setOpen(false)}
          onSelect={(address) => {
            onSelect(address);
            setOpen(false);
          }}
        />
      )}
    </>
  );
}

function ContactPicker({
  chainId,
  networkName,
  trigger,
  onClose,
  onSelect,
}: {
  chainId: number;
  networkName?: string | undefined;
  trigger: RefObject<HTMLButtonElement | null>;
  onClose(): void;
  onSelect(address: string): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const contacts = useContacts().forChain(chainId);
  const term = query.trim().toLowerCase();
  const matching = contacts
    .filter(
      (contact) =>
        contact.name.toLowerCase().includes(term) || contact.address.toLowerCase().includes(term),
    )
    .slice(0, MAX_RESULTS);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    search.current?.focus();
    return () => {
      element?.close();
      if (trigger.current?.isConnected) trigger.current.focus();
    };
  }, [trigger]);
  const backdrop = useDialogBackdrop(onClose);
  return (
    <dialog
      {...backdrop}
      ref={dialog}
      className="dialog"
      data-testid="contact-picker"
      aria-labelledby="contact-picker-heading"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <div className="dialog-header">
        <h2 id="contact-picker-heading">Choose contact</h2>
        <button
          type="button"
          className="dialog-close"
          aria-label="Close contact picker"
          onClick={onClose}
        >
          <Icon name="close" size={18} />
        </button>
      </div>
      <div className="dialog-body">
        <p>
          {networkName ?? `Chain ${chainId}`} · Chain {chainId}
        </p>
        <div className="field">
          <label htmlFor="contact-picker-search">Search contacts</label>
          <input
            ref={search}
            id="contact-picker-search"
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
          <ul className="option-list" aria-label="Matching contacts">
            {matching.map((contact) => (
              <li key={contact.address}>
                <button
                  type="button"
                  className="option-row"
                  data-testid="contact-picker-option"
                  onClick={() => onSelect(contact.address)}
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
        {matching.length === MAX_RESULTS && contacts.length > MAX_RESULTS && (
          <p>Showing 8 contacts. Refine the search to narrow the list.</p>
        )}
      </div>
    </dialog>
  );
}
