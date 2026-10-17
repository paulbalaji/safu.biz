import { useRef, type MouseEvent, type PointerEvent } from "react";

function outside(event: MouseEvent<HTMLDialogElement> | PointerEvent<HTMLDialogElement>) {
  if (event.target !== event.currentTarget) return false;
  const bounds = event.currentTarget.getBoundingClientRect();
  return (
    event.clientX < bounds.left ||
    event.clientX > bounds.right ||
    event.clientY < bounds.top ||
    event.clientY > bounds.bottom
  );
}

/** Dismiss only a complete backdrop gesture, never a drag from dialog content. */
export function useDialogBackdrop(onDismiss: () => void) {
  const startedOutside = useRef(false);
  return {
    onPointerDown(event: PointerEvent<HTMLDialogElement>) {
      startedOutside.current = event.isPrimary && event.button === 0 && outside(event);
    },
    onPointerCancel() {
      startedOutside.current = false;
    },
    onClick(event: MouseEvent<HTMLDialogElement>) {
      const dismiss = startedOutside.current && outside(event);
      startedOutside.current = false;
      // A second click on the opening control can land on the new backdrop.
      if (dismiss && event.detail === 1) onDismiss();
    },
  };
}
