import { useEffect, useRef } from "react";

/** One debounced attempt per visible input context; Retry remains deliberate. */
export function useAutomaticLookup(key: string | undefined, lookup: () => void, blocked = false) {
  const latest = useRef(lookup);
  const attempted = useRef<string | undefined>(undefined);
  const activeKey = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (activeKey.current !== key) {
      activeKey.current = key;
      attempted.current = undefined;
    }
    latest.current = lookup;
  });
  useEffect(() => {
    if (!key || blocked || attempted.current === key) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function schedule() {
      clearTimeout(timer);
      if (document.visibilityState === "hidden" || attempted.current === key) return;
      timer = setTimeout(() => {
        if (
          activeKey.current !== key ||
          document.visibilityState === "hidden" ||
          attempted.current === key
        )
          return;
        attempted.current = key;
        latest.current();
      }, 400);
    }
    document.addEventListener("visibilitychange", schedule);
    schedule();
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [key, blocked]);
  return () => {
    activeKey.current = key;
    attempted.current = key;
  };
}
