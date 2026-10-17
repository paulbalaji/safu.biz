import { useEffect, useState } from "react";

/** One display clock per visible surface; it never requests or authorizes data. */
export function useActivityDateNow(active: boolean, ticking: boolean, context: string): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    let timer: ReturnType<typeof setInterval> | undefined;
    function synchronize() {
      clearInterval(timer);
      setNow(Date.now());
      if (document.visibilityState === "visible" && ticking)
        timer = setInterval(() => setNow(Date.now()), 60_000);
    }
    synchronize();
    document.addEventListener("visibilitychange", synchronize);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", synchronize);
    };
  }, [active, ticking, context]);
  return now;
}
