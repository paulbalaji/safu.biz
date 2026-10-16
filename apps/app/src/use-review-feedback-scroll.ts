import { useEffect, useRef } from "react";

/** Reveal an explicit preparation refusal beside its action, without moving focus. */
export function useReviewFeedbackScroll(message: string | undefined) {
  const action = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (message) action.current?.scrollIntoView({ block: "nearest" });
  }, [message]);
  return action;
}
