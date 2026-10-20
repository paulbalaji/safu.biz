import { useDialogBackdrop } from "../use-dialog-backdrop.js";
import { useEffect, useId, useRef, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import type { SafeStateSnapshot } from "@safu/core";
import { Icon } from "../Icon.js";
import "./ReceiveDialog.css";

interface Props {
  name: string;
  safe: SafeStateSnapshot["safe"];
  chainId: number;
  networkName: string;
  onCopy(): Promise<boolean>;
  onClose(): void;
}

export function ReceiveDialog(props: Props) {
  return <ScopedReceiveDialog key={`${props.chainId}:${props.safe}`} {...props} />;
}
function ScopedReceiveDialog({ name, safe, chainId, networkName, onCopy, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const mounted = useRef(false);
  const copying = useRef(false);
  const id = useId();
  const [copyState, setCopyState] = useState<"idle" | "copying" | "copied" | "failed">("idle");
  useEffect(() => {
    const element = dialog.current;
    const previous = document.activeElement;
    mounted.current = true;
    element?.showModal();
    return () => {
      mounted.current = false;
      element?.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);
  async function copy() {
    if (copying.current) return;
    copying.current = true;
    setCopyState("copying");
    let copied = false;
    try {
      copied = await onCopy();
    } catch {
      copied = false;
    }
    if (!mounted.current) return;
    copying.current = false;
    setCopyState(copied ? "copied" : "failed");
  }
  const backdrop = useDialogBackdrop(onClose);
  return (
    <dialog
      {...backdrop}
      ref={dialog}
      className="dialog receive-dialog"
      data-testid="receive-dialog"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-network-note`}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <div className="dialog-header">
        <h2 id={`${id}-title`}>Receive</h2>
        <button
          type="button"
          className="dialog-close"
          data-testid="close-receive-dialog"
          aria-label="Close receive dialog"
          onClick={onClose}
          autoFocus
        >
          <Icon name="close" size={18} />
        </button>
      </div>
      <div className="dialog-body">
        <div className="receive-dialog-account">
          <strong>{name}</strong>
          <span data-testid="receive-network">
            {networkName} · Chain {chainId}
          </span>
        </div>
        <div className="receive-dialog-qr">
          <QRCodeSVG
            value={`ethereum:${safe}@${chainId}`}
            size={176}
            level="M"
            boostLevel={false}
            marginSize={4}
            bgColor="#ffffff"
            fgColor="#183b30"
            title={`Receive on ${networkName} at ${safe}`}
            data-testid="receive-qr"
          />
        </div>
        <div className="receive-dialog-address">
          <span>Safe address</span>
          <code data-testid="receive-address">{safe}</code>
        </div>
        <p id={`${id}-network-note`}>
          Choose {networkName} in the sending wallet. The QR code includes this network.
        </p>
        <button
          type="button"
          className="button button-dark"
          data-testid="copy-receive-address"
          disabled={copyState === "copying"}
          onClick={() => void copy()}
        >
          <Icon name={copyState === "copied" ? "check" : "copy"} />
          {copyState === "copied"
            ? "Copied"
            : copyState === "copying"
              ? "Copying…"
              : "Copy address"}
        </button>
        {copyState === "copied" && (
          <p className="receive-dialog-feedback" role="status" data-testid="receive-copy-success">
            Address copied.
          </p>
        )}
        {copyState === "failed" && (
          <p
            className="receive-dialog-feedback error-message"
            role="alert"
            data-testid="receive-copy-error"
          >
            Could not copy this address. Select it above and copy manually.
          </p>
        )}
      </div>
    </dialog>
  );
}
