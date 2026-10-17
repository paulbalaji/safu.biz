import { useMemo, useRef, useState } from "react";
import { useContacts } from "../contacts-context.js";
import { MAX_CONTACTS_PER_CHAIN, type Contact } from "../contacts.js";
import "./Contacts.css";

interface Draft {
  name: string;
  address: string;
}
const emptyDraft: Draft = { name: "", address: "" };

export function Contacts({
  chainId,
  networkName,
}: {
  chainId: number;
  networkName?: string | undefined;
}) {
  const book = useContacts();
  const contacts = book.forChain(chainId);
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [editing, setEditing] = useState<Contact>();
  const [error, setError] = useState<string>();
  const addName = useRef<HTMLInputElement>(null);
  const term = query.trim().toLowerCase();
  const matching = useMemo(
    () =>
      contacts.filter(
        (contact) =>
          contact.name.toLowerCase().includes(term) || contact.address.toLowerCase().includes(term),
      ),
    [contacts, term],
  );
  function message(failure: unknown) {
    setError(failure instanceof Error ? failure.message.slice(0, 240) : "Contact update failed.");
  }
  function add() {
    setError(undefined);
    try {
      book.add({ chainId, ...draft });
      setDraft(emptyDraft);
      addName.current?.focus();
    } catch (failure) {
      message(failure);
    }
  }
  function save() {
    if (!editing) return;
    setError(undefined);
    try {
      book.edit(editing, { chainId, ...draft });
      setEditing(undefined);
      setDraft(emptyDraft);
    } catch (failure) {
      message(failure);
    }
  }
  return (
    <section className="contacts-page" data-testid="contacts-page">
      <div className="contacts-intro">
        <div>
          <p className="eyebrow">SAVED IN THIS BROWSER</p>
          <h2>Address book</h2>
        </div>
        <span className="chain-tag">
          {networkName ?? `Chain ${chainId}`} · Chain {chainId}
        </span>
      </div>
      <p className="contacts-advisory">
        Names are advisory. Safu keeps complete addresses available for review before approval and
        uses fresh Safe state for owners and approval authority. These contacts are available to
        every Safe on this chain.
      </p>
      {book.warning && (
        <div className="contacts-warning" role="status" data-testid="contacts-storage-warning">
          <p>{book.warning}</p>
          <button
            type="button"
            className="button button-light"
            data-testid={book.unreadable ? "reset-contacts" : "retry-save-contacts"}
            onClick={() => {
              setError(undefined);
              if (book.unreadable) {
                setEditing(undefined);
                setDraft(emptyDraft);
              }
              if (book.unreadable) book.reset();
              else book.retry();
            }}
          >
            {book.unreadable ? "Reset saved contact data" : "Retry saving contacts"}
          </button>
        </div>
      )}
      <form
        className="contact-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (editing) save();
          else add();
        }}
      >
        <label htmlFor="contact-name">Name</label>
        <input
          ref={addName}
          id="contact-name"
          data-testid="contact-name"
          value={draft.name}
          maxLength={60}
          autoComplete="off"
          onChange={(event) => setDraft({ ...draft, name: event.target.value })}
        />
        <label htmlFor="contact-address">Address</label>
        <input
          id="contact-address"
          data-testid="contact-address"
          value={draft.address}
          maxLength={128}
          placeholder="0x…"
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => setDraft({ ...draft, address: event.target.value })}
        />
        <div className="contact-form-actions">
          <button
            type="submit"
            className="button button-dark"
            data-testid="save-contact"
            disabled={!draft.name || !draft.address}
          >
            {editing ? "Save changes" : "Add contact"}
          </button>
          {editing && (
            <button
              type="button"
              className="text-button"
              data-testid="cancel-contact-edit"
              onClick={() => {
                setEditing(undefined);
                setDraft(emptyDraft);
                setError(undefined);
              }}
            >
              Cancel
            </button>
          )}
        </div>
      </form>
      {error && (
        <p className="inline-error" role="alert" data-testid="contact-error">
          {error}
        </p>
      )}
      <div className="contacts-list-heading">
        <div>
          <h3>Contacts</h3>
          <span className="muted">
            {contacts.length} of {MAX_CONTACTS_PER_CHAIN}
          </span>
        </div>
        <input
          type="search"
          aria-label="Search contacts"
          data-testid="contacts-search"
          value={query}
          maxLength={128}
          placeholder="Search name or address"
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      {matching.length === 0 ? (
        <p className="contacts-empty" data-testid="contacts-empty">
          {contacts.length === 0
            ? "No contacts saved on this chain."
            : "No contacts match this search."}
        </p>
      ) : (
        <ul className="contacts-list">
          {matching.map((contact) => (
            <li key={contact.address} data-testid="contact-row">
              <div>
                <strong>{contact.name}</strong>
                <code>{contact.address}</code>
                <small>
                  {networkName ?? `Chain ${chainId}`} · Chain {chainId}
                </small>
              </div>
              <div className="contact-row-actions">
                <button
                  type="button"
                  className="text-button"
                  data-testid="edit-contact"
                  onClick={() => {
                    setEditing(contact);
                    setDraft({ name: contact.name, address: contact.address });
                    setError(undefined);
                    requestAnimationFrame(() => addName.current?.focus());
                  }}
                >
                  Edit
                </button>
                <button
                  type="button"
                  className="text-button remove-button"
                  data-testid="remove-contact"
                  onClick={() => {
                    setError(undefined);
                    try {
                      book.remove(contact);
                      if (editing?.address === contact.address) {
                        setEditing(undefined);
                        setDraft(emptyDraft);
                      }
                      requestAnimationFrame(() => addName.current?.focus());
                    } catch (failure) {
                      message(failure);
                    }
                  }}
                >
                  Remove
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
