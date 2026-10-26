import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useContacts } from "../contacts-context.js";
import { MAX_CONTACTS_PER_CHAIN, type Contact } from "../contacts.js";
import "./Contacts.css";

interface Draft {
  name: string;
  address: string;
}
export interface ContactsSession {
  query: string;
  draft: Draft;
  editing: Contact | undefined;
  error: string | undefined;
  editorOpen: boolean;
  returnAddress: string;
}
const emptyDraft: Draft = { name: "", address: "" };

export function Contacts({
  chainId,
  networkName,
  initialSession,
  onRestored,
  sendDisabled,
  onSend,
}: {
  chainId: number;
  networkName?: string | undefined;
  initialSession?: ContactsSession | undefined;
  onRestored(): void;
  sendDisabled: boolean;
  onSend(contact: Contact, session: ContactsSession): void;
}) {
  const book = useContacts();
  const contacts = book.forChain(chainId);
  const [query, setQuery] = useState(initialSession?.query ?? "");
  const [draft, setDraft] = useState<Draft>(initialSession?.draft ?? emptyDraft);
  const [editing, setEditing] = useState<Contact | undefined>(initialSession?.editing);
  const [error, setError] = useState<string | undefined>(initialSession?.error);
  const search = useRef<HTMLInputElement>(null);
  const addName = useRef<HTMLInputElement>(null);
  const editor = useRef<HTMLDetailsElement>(null);
  const returnSend = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!initialSession) return;
    if (editor.current) editor.current.open = initialSession.editorOpen;
    const target = returnSend.current;
    // Restore before paint so a delayed focus change cannot interrupt new input.
    if (target?.isConnected && !target.disabled) target.focus();
    else search.current?.focus();
    onRestored();
  }, [initialSession, onRestored]);
  function closeEditor() {
    if (!editor.current) return;
    editor.current.open = false;
    editor.current.querySelector<HTMLElement>(":scope > summary")?.focus();
  }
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
      <p className="contacts-advisory">
        Saved in this browser. Shared by your Safes on {networkName ?? `chain ${chainId}`}.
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
      <details ref={editor} className="disclosure contact-editor" data-testid="contact-editor">
        <summary>{editing ? "Edit contact" : "Add contact"}</summary>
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
                  closeEditor();
                }}
              >
                Cancel
              </button>
            )}
          </div>
        </form>
      </details>
      {error && (
        <p className="inline-error" role="alert" data-testid="contact-error">
          {error}
        </p>
      )}
      <div className="contacts-list-heading">
        <div>
          <h2>Saved contacts</h2>
          <span className="badge badge-numeric">
            {contacts.length < MAX_CONTACTS_PER_CHAIN
              ? contacts.length
              : `${contacts.length} of ${MAX_CONTACTS_PER_CHAIN}`}
          </span>
        </div>
        <input
          ref={search}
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
        <div className="empty-state" data-testid="contacts-empty">
          <span>
            {contacts.length === 0
              ? "No contacts saved on this chain."
              : "No contacts match this search."}
          </span>
          {contacts.length > 0 && term.length > 0 && (
            <button
              type="button"
              className="text-button contacts-clear-search"
              data-testid="contacts-clear-search"
              onClick={() => {
                setQuery("");
                search.current?.focus();
              }}
            >
              Clear search
            </button>
          )}
        </div>
      ) : (
        <div className="contacts-list-surface">
          <div className="contacts-list-columns" aria-hidden="true">
            <span>Name</span>
            <span>Address</span>
            <span>Actions</span>
          </div>
          <ul className="contacts-list">
            {matching.map((contact) => (
              <li key={contact.address} data-testid="contact-row">
                <strong className="contact-name">{contact.name}</strong>
                <code className="contact-address">{contact.address}</code>
                <div className="contact-row-actions">
                  <button
                    ref={initialSession?.returnAddress === contact.address ? returnSend : undefined}
                    type="button"
                    className="text-button"
                    data-testid="send-to-contact"
                    aria-label={`Send to ${contact.name}`}
                    disabled={sendDisabled}
                    onClick={() => {
                      try {
                        onSend(contact, {
                          query,
                          draft: { ...draft },
                          editing: editing ? { ...editing } : undefined,
                          error,
                          editorOpen: editor.current?.open ?? false,
                          returnAddress: contact.address,
                        });
                      } catch (failure) {
                        message(failure);
                      }
                    }}
                  >
                    Send
                  </button>
                  <button
                    type="button"
                    className="text-button"
                    data-testid="edit-contact"
                    onClick={() => {
                      setEditing(contact);
                      setDraft({ name: contact.name, address: contact.address });
                      setError(undefined);
                      if (editor.current) editor.current.open = true;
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
                        requestAnimationFrame(() => {
                          if (editor.current?.open) addName.current?.focus();
                          else
                            editor.current?.querySelector<HTMLElement>(":scope > summary")?.focus();
                        });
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
        </div>
      )}
    </section>
  );
}
