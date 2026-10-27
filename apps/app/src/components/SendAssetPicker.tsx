import { useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import type { SafeBalanceSnapshot, SafeTokenSnapshot } from "@safu/core";
import { formatUnits } from "viem";
import type { NativeCurrency } from "../proposals.js";
import { assetBalanceLabel } from "../asset-format.js";
import { useDialogBackdrop } from "../use-dialog-backdrop.js";
import { Icon } from "../Icon.js";
import { NativeAssetLogo, TokenLogo } from "./AssetLogo.js";
import "./SendAssetPicker.css";

interface Choice {
  value: string;
  symbol: string;
  token?: string | undefined;
  observed?: { units: string; decimals: number; block: string } | undefined;
}
interface Props {
  chainId: number;
  safe: string;
  assets: readonly SafeTokenSnapshot[];
  value: string;
  nativeCurrency?: NativeCurrency | undefined;
  nativeBalance?: SafeBalanceSnapshot | undefined;
  disabled: boolean;
  onSelect(value: string): void;
}

/** Chooses among already observed assets. It owns no reads or selected-asset state. */
export function SendAssetPicker(props: Props) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const native = props.nativeBalance;
  const choices: Choice[] = [
    {
      value: "native",
      symbol: props.nativeCurrency?.nativeCurrencySymbol ?? "Native currency",
      observed:
        native &&
        props.nativeCurrency &&
        native.chainId === props.chainId &&
        native.safe === props.safe
          ? {
              units: native.balance,
              decimals: props.nativeCurrency.nativeCurrencyDecimals,
              block: native.blockNumber,
            }
          : undefined,
    },
    ...props.assets.flatMap((asset): Choice[] =>
      asset.chainId === props.chainId &&
      asset.safe === props.safe &&
      asset.balance !== null &&
      asset.decimals !== null
        ? [
            {
              value: asset.token,
              token: asset.token,
              symbol: asset.symbol ?? "Token",
              observed: {
                units: asset.balance,
                decimals: asset.decimals,
                block: asset.blockNumber,
              },
            },
          ]
        : [],
    ),
  ];
  const selected = choices.find((choice) => choice.value === props.value);
  useEffect(() => {
    if (props.disabled) setOpen(false);
  }, [props.disabled]);
  return (
    <>
      <label htmlFor="send-asset" id={`${id}-label`}>
        Asset
      </label>
      <button
        ref={trigger}
        id="send-asset"
        type="button"
        className="send-asset-trigger"
        data-testid="send-asset"
        data-asset={props.value}
        disabled={props.disabled}
        aria-labelledby={`${id}-label ${id}-value`}
        aria-haspopup="dialog"
        aria-expanded={open && !props.disabled}
        aria-controls={open && !props.disabled ? `${id}-dialog` : undefined}
        onClick={() => setOpen(true)}
      >
        <span
          id={`${id}-value`}
          className="send-asset-current"
          data-testid={selected?.token ? "send-token-context" : undefined}
        >
          <strong>{selected?.symbol ?? "Asset unavailable"}</strong>
          {selected?.token && <code>{selected.token}</code>}
        </span>
        <Icon name="chevronDown" size={16} />
      </button>
      {open && !props.disabled && (
        <AssetDialog
          id={id}
          chainId={props.chainId}
          choices={choices}
          value={props.value}
          trigger={trigger}
          onClose={() => setOpen(false)}
          onSelect={props.onSelect}
        />
      )}
    </>
  );
}

function AssetDialog({
  id,
  chainId,
  choices,
  value,
  trigger,
  onClose,
  onSelect,
}: {
  id: string;
  chainId: number;
  choices: readonly Choice[];
  value: string;
  trigger: RefObject<HTMLButtonElement | null>;
  onClose(): void;
  onSelect(value: string): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const restoreFocus = useRef(false);
  const [query, setQuery] = useState("");
  const term = query.trim().toLowerCase();
  const matching = choices.filter(
    (choice) =>
      choice.symbol.toLowerCase().includes(term) ||
      (choice.token ? choice.token.toLowerCase().includes(term) : "native currency".includes(term)),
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
  function choose(next: string) {
    if (
      !trigger.current?.isConnected ||
      trigger.current.disabled ||
      !choices.some((choice) => choice.value === next)
    )
      return;
    // A native select does not emit change for the selected value. Preserve drafts.
    if (next !== value) onSelect(next);
    close();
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
      className="dialog send-asset-picker"
      data-testid="send-asset-picker"
      aria-labelledby={`${id}-heading`}
      onKeyDown={navigate}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <div className="dialog-header">
        <h2 id={`${id}-heading`}>Choose asset</h2>
        <button
          type="button"
          className="dialog-close"
          aria-label="Close asset picker"
          onClick={close}
        >
          <Icon name="close" size={18} />
        </button>
      </div>
      <div className="dialog-body">
        <div className="field">
          <label htmlFor={`${id}-search`}>Search assets</label>
          <input
            ref={search}
            id={`${id}-search`}
            type="search"
            data-testid="send-asset-search"
            value={query}
            maxLength={128}
            placeholder="Symbol or contract address"
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        {matching.length === 0 ? (
          <p role="status">No assets match this search.</p>
        ) : (
          <ul ref={list} className="send-asset-options" aria-label="Known assets">
            {matching.map((choice) => {
              const exactBalance = choice.observed
                ? `${formatUnits(BigInt(choice.observed.units), choice.observed.decimals)} ${choice.symbol} at block ${choice.observed.block}`
                : undefined;
              return (
                <li key={choice.value}>
                  <button
                    type="button"
                    className="send-asset-option"
                    data-testid="send-asset-option"
                    data-asset={choice.value}
                    aria-pressed={choice.value === value}
                    onClick={() => choose(choice.value)}
                  >
                    {choice.token ? (
                      <TokenLogo chainId={chainId} token={choice.token} />
                    ) : (
                      <NativeAssetLogo chainId={chainId} />
                    )}
                    <span className="send-asset-identity">
                      <span className="send-asset-heading">
                        <strong className="send-asset-symbol" title={choice.symbol}>
                          {choice.symbol}
                        </strong>
                        <span
                          className="send-asset-balance"
                          title={exactBalance ?? "Observed balance unavailable"}
                        >
                          <span className="send-asset-balance-visible" aria-hidden="true">
                            {choice.observed
                              ? assetBalanceLabel(choice.observed.units, choice.observed.decimals)
                              : "Unavailable"}
                          </span>
                          <span className="sr-only send-asset-balance-exact">
                            {exactBalance
                              ? `Observed balance: ${exactBalance}`
                              : "Observed balance unavailable"}
                          </span>
                        </span>
                      </span>
                      {choice.token ? <code>{choice.token}</code> : <small>Native currency</small>}
                    </span>
                    <span className="send-asset-selected" aria-hidden="true">
                      {choice.value === value && <Icon name="check" size={16} />}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </dialog>
  );
}
