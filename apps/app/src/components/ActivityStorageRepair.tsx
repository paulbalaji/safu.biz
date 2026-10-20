import { useDialogBackdrop } from "../use-dialog-backdrop.js";
import { useEffect, useMemo, useRef, useState } from "react";
import { activityRawBackup, type ActivityResetResult } from "../safe-activity.js";
import "./ActivityStorageRepair.css";

interface Props {
  raw: string | undefined;
  onReset(raw: string): Promise<ActivityResetResult>;
}
/** Destructive recovery is explicit and confined to the imported snapshot key. */
export function ActivityStorageRepair({ raw, onReset }: Props) {
  const [confirmation, setConfirmation] = useState<{ raw: string }>();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string>();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (confirmation) dialog.current?.showModal();
  }, [confirmation]);
  const backup = useMemo(() => (raw === undefined ? undefined : activityRawBackup(raw)), [raw]);
  function close() {
    if (pending) return;
    dialog.current?.close();
    setConfirmation(undefined);
  }
  function download() {
    if (raw === undefined || !activityRawBackup(raw).available) return;
    let url: string | undefined;
    try {
      url = URL.createObjectURL(new Blob([raw], { type: "text/plain;charset=utf-8" }));
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "safu-unreadable-imported-snapshots.txt";
      anchor.click();
      setMessage(
        "Backup download requested. Check the file was saved before resetting; a request does not prove it was saved.",
      );
    } catch {
      setMessage("Could not request the backup download. The unreadable data was not changed.");
    } finally {
      if (url) {
        const downloadUrl = url;
        setTimeout(() => URL.revokeObjectURL(downloadUrl), 0);
      }
    }
  }
  async function reset() {
    if (!confirmation || pending) return;
    setPending(true);
    try {
      const result = await onReset(confirmation.raw);
      if (result.status === "reset") {
        dialog.current?.close();
        setConfirmation(undefined);
      } else setMessage(result.message);
    } catch {
      setMessage(
        "The reset could not be confirmed. Keep your backup and reload before importing again.",
      );
    } finally {
      setPending(false);
    }
  }
  const backdrop = useDialogBackdrop(close);
  return (
    <section
      className="panel activity-storage-repair"
      data-testid="activity-storage-repair"
      aria-label="Repair imported snapshots"
    >
      <h2>Imported snapshot storage needs attention</h2>
      <p>
        Reset removes all stored imported transaction snapshots and this tab's unsaved source pages.
        Saved Safes, tracked tokens, checked transactions and submission references are separate.
      </p>
      <p>
        Download unsaved source pages before reloading or closing other Safu tabs. Older open
        versions may still write data; this repair coordinates updated tabs only.
      </p>
      {raw === undefined ? (
        <p>
          Browser storage could not be accessed. An exact reset cannot be confirmed until it is
          accessible.
        </p>
      ) : (
        <div className="activity-storage-repair-actions">
          {backup?.available ? (
            <button
              className="text-button"
              data-testid="backup-unreadable-activity"
              onClick={download}
            >
              Download unreadable snapshot data
            </button>
          ) : (
            <p>{backup?.reason} You can still explicitly reset without a backup.</p>
          )}
          <button
            className="button button-light"
            data-testid="reset-unreadable-activity"
            onClick={(event) => {
              event.currentTarget.focus();
              setMessage(undefined);
              setConfirmation({ raw });
            }}
          >
            Reset imported snapshots
          </button>
        </div>
      )}
      {message && (
        <p role="status" data-testid="activity-repair-message">
          {message}
        </p>
      )}
      <dialog
        {...backdrop}
        ref={dialog}
        className="dialog activity-reset-dialog"
        data-testid="activity-reset-dialog"
        onCancel={(event) => {
          event.preventDefault();
          close();
        }}
        aria-labelledby="activity-reset-heading"
      >
        <div className="dialog-header">
          <h2 id="activity-reset-heading">Reset imported snapshots?</h2>
        </div>
        <div className="dialog-body">
          <p>
            This discards unreadable stored snapshots for every Safe and this tab's unsaved source
            pages. Keep any downloads you need. It does not change onchain accounts or send a
            transaction.
          </p>
          <p>A requested backup download does not confirm the file was saved.</p>
          {message && (
            <p className="activity-reset-message" role="status">
              {message}
            </p>
          )}
        </div>
        <div className="dialog-footer dialog-actions">
          <button
            className="button button-light"
            data-testid="cancel-activity-reset"
            disabled={pending}
            onClick={close}
          >
            Keep snapshots
          </button>
          <button
            className="button button-dark"
            data-testid="confirm-activity-reset"
            disabled={pending}
            onClick={() => void reset()}
          >
            {pending ? "Resetting…" : "Reset imported snapshots"}
          </button>
        </div>
      </dialog>
    </section>
  );
}
