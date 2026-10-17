import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  CONTACTS_KEY,
  addContact,
  contactsForChain,
  editContact,
  loadContacts,
  removeContact,
  repairContacts,
  resolveContact,
  updateContacts,
  type Contact,
  type ContactStoreResult,
} from "./contacts.js";

interface ContactsValue extends ContactStoreResult {
  forChain(chainId: number): Contact[];
  resolve(chainId: number, address: string): Contact | undefined;
  add(input: unknown): void;
  edit(expected: Contact, input: unknown): void;
  remove(expected: Contact): void;
  repair(): void;
}

const unavailable = () => {
  throw new Error("Contacts provider is unavailable.");
};
const emptyValue: ContactsValue = {
  contacts: [],
  forChain: () => [],
  resolve: () => undefined,
  add: unavailable,
  edit: unavailable,
  remove: unavailable,
  repair: unavailable,
};
const ContactsContext = createContext<ContactsValue>(emptyValue);

export function ContactsProvider({ children }: { children: ReactNode }) {
  const initial = useMemo(() => loadContacts(), []);
  const [state, setState] = useState<ContactStoreResult>(initial);
  const stateRef = useRef(state);
  const sessionOnly = useRef(initial.warning !== undefined);
  const sessionDirty = useRef(false);
  stateRef.current = state;

  useEffect(() => {
    const changed = (event: StorageEvent) => {
      if (event.key !== CONTACTS_KEY && event.key !== null) return;
      if (sessionOnly.current && sessionDirty.current) return;
      const current = loadContacts();
      sessionOnly.current = current.warning !== undefined;
      sessionDirty.current = false;
      const next = current.warning ? { ...current, contacts: stateRef.current.contacts } : current;
      stateRef.current = next;
      setState(next);
    };
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, []);

  const mutate = useCallback((operation: (contacts: readonly Contact[]) => Contact[]) => {
    const result = updateContacts(stateRef.current.contacts, sessionOnly.current, operation);
    sessionOnly.current = result.warning !== undefined;
    sessionDirty.current = result.warning !== undefined;
    stateRef.current = result;
    setState(result);
  }, []);
  const add = useCallback(
    (input: unknown) => mutate((contacts) => addContact(contacts, input)),
    [mutate],
  );
  const edit = useCallback(
    (expected: Contact, input: unknown) =>
      mutate((contacts) => editContact(contacts, expected, input)),
    [mutate],
  );
  const remove = useCallback(
    (expected: Contact) => mutate((contacts) => removeContact(contacts, expected)),
    [mutate],
  );
  const repair = useCallback(() => {
    const result = repairContacts(stateRef.current.contacts);
    sessionOnly.current = result.warning !== undefined;
    sessionDirty.current = result.warning !== undefined;
    stateRef.current = result;
    setState(result);
  }, []);
  const value = useMemo<ContactsValue>(
    () => ({
      ...state,
      forChain: (chainId) => contactsForChain(state.contacts, chainId),
      resolve: (chainId, address) => resolveContact(state.contacts, chainId, address),
      add,
      edit,
      remove,
      repair,
    }),
    [state, add, edit, remove, repair],
  );
  return <ContactsContext.Provider value={value}>{children}</ContactsContext.Provider>;
}

export const useContacts = () => useContext(ContactsContext);
