import { useContacts } from "../contacts-context.js";

export function AddressIdentity({
  chainId,
  address,
  className = "",
  compact = false,
  testId,
}: {
  chainId: number;
  address: string;
  className?: string;
  compact?: boolean;
  testId?: string;
}) {
  const contact = useContacts().resolve(chainId, address);
  return (
    <span
      className={`address-identity${contact ? " contact-match" : ""}${className ? ` ${className}` : ""}`}
      data-testid={testId}
    >
      {contact && (
        <>
          <strong data-testid={testId ? `${testId}-name` : undefined}>{contact.name}</strong>
          <small className="contact-provenance" aria-label="Saved contact">
            Saved
          </small>
        </>
      )}
      <code>{compact ? `${address.slice(0, 6)}…${address.slice(-4)}` : address}</code>
    </span>
  );
}
