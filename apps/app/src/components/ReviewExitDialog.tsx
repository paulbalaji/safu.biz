import { useDialogBackdrop } from "../use-dialog-backdrop.js";
import { useEffect, useRef } from "react";

export function ReviewExitDialog({ onStay, onLeave }: { onStay(): void; onLeave(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const restoreFocus = useRef(false);
  useEffect(() => {
    const element = dialog.current;
    const previous = document.activeElement;
    element?.showModal();
    return () => {
      element?.close();
      if (restoreFocus.current && previous instanceof HTMLElement && previous.isConnected)
        previous.focus();
    };
  }, []);
  function stay() {
    restoreFocus.current = true;
    onStay();
  }
  const backdrop = useDialogBackdrop(stay);
  return (
    <dialog
      {...backdrop}
      ref={dialog}
      className="dialog review-exit-dialog"
      data-testid="review-exit-dialog"
      aria-labelledby="review-exit-heading"
      aria-describedby="review-exit-description"
      onCancel={(event) => {
        event.preventDefault();
        stay();
      }}
    >
      <div className="dialog-header">
        <h2 id="review-exit-heading">Leave this review?</h2>
      </div>
      <div className="dialog-body">
        <p id="review-exit-description">
          Leaving clears the approvals collected here. Stay to download them first, or leave and
          clear this review.
        </p>
        <p>A download request does not confirm the file was saved.</p>
      </div>
      <div className="dialog-footer dialog-actions">
        <button
          type="button"
          className="button button-light"
          data-testid="stay-on-review"
          onClick={(event) => {
            if (event.detail <= 1) stay();
          }}
          autoFocus
        >
          Stay
        </button>
        <button
          type="button"
          className="button button-dark"
          data-testid="leave-review"
          onClick={(event) => {
            if (event.detail <= 1) onLeave();
          }}
        >
          Leave and clear approvals
        </button>
      </div>
    </dialog>
  );
}
