import { functionArgumentText } from "../function-argument.js";
import { AddressIdentity } from "./AddressIdentity.js";
import { Icon } from "../Icon.js";
import { selectExactValue } from "./TransactionFields.js";
import "./DecodedArgumentValue.css";

/** Presentation only; exact decoded text and its escaping remain unchanged. */
export function DecodedArgumentValue({
  argument,
  label,
  chainId,
}: {
  argument: Parameters<typeof functionArgumentText>[0];
  label: string;
  chainId: number;
}) {
  const text = functionArgumentText(argument);
  const value = argument.value;
  const context = `${label} (${argument.type})`;
  const exact = (
    <pre
      className="decoded-argument-value"
      tabIndex={0}
      aria-label={`${context}. Select exact value to copy.`}
      onFocus={(event) => selectExactValue(event.currentTarget)}
      onClick={(event) => selectExactValue(event.currentTarget)}
      onKeyDown={(event) => {
        const element = event.currentTarget;
        if (
          (event.key !== "Home" && event.key !== "End") ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey ||
          element.scrollHeight <= element.clientHeight
        )
          return;
        event.preventDefault();
        element.scrollTop = event.key === "Home" ? 0 : element.scrollHeight;
      }}
    >
      {text}
    </pre>
  );
  if (argument.type === "address" && typeof value === "string" && /^0x[0-9a-fA-F]{40}$/.test(value))
    return (
      <details className="decoded-argument-disclosure decoded-argument-address">
        <summary aria-label={`Show full address for ${value}. ${context}`}>
          <AddressIdentity chainId={chainId} address={value} compact />
          <Icon name="chevronDown" size={12} />
        </summary>
        {exact}
      </details>
    );
  if (text.length <= 160) return exact;
  const size =
    argument.type === "bytes" && typeof value === "string" && /^0x(?:[0-9a-fA-F]{2})*$/.test(value)
      ? `${(value.length - 2) / 2} bytes`
      : argument.type === "string" && typeof value === "string"
        ? `${Array.from(value).length} characters`
        : Array.isArray(value)
          ? `${value.length} items`
          : "Long formatted value";
  return (
    <details className="decoded-argument-disclosure intent-argument-value">
      <summary aria-label={`${context}. ${size} · Show full value`}>
        <span>{size} · Show full value</span>
        <Icon name="chevronDown" size={12} />
      </summary>
      {exact}
    </details>
  );
}
