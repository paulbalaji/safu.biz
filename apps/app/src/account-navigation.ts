import { useEffect, useRef } from "react";
import { buildRoute, parseRoute, type AppRoute } from "./account-routes.js";

type Entry = { session: string; index: number };
const entryKey = "safu.navigation";
function readEntry(state: unknown): Entry | undefined {
  if (typeof state !== "object" || state === null || !(entryKey in state)) return undefined;
  const entry: unknown = Reflect.get(state, entryKey);
  if (typeof entry !== "object" || entry === null) return undefined;
  const session: unknown = Reflect.get(entry, "session");
  const index: unknown = Reflect.get(entry, "index");
  return typeof session === "string" && typeof index === "number" && Number.isSafeInteger(index)
    ? { session, index }
    : undefined;
}
const currentUrl = () =>
  `${window.location.pathname}${window.location.search}${window.location.hash}`;

/** Keeps native Back/Forward entries and restores a blocked entry before asking to leave. */
export function useAccountNavigation(
  onVisit: (route: ReturnType<typeof parseRoute>) => void,
  onBlocked: (route: ReturnType<typeof parseRoute>) => void,
  blocked: boolean,
  onCommit: () => void,
) {
  const live = useRef({ onVisit, onBlocked, blocked, onCommit });
  live.current = { onVisit, onBlocked, blocked, onCommit };
  const current = useRef<Entry & { url: string }>({
    ...(readEntry(window.history.state) ?? { session: crypto.randomUUID(), index: 0 }),
    url: currentUrl(),
  });
  const restoring = useRef<{ entry: Entry; url: string } | undefined>(undefined);
  const pending = useRef<{ entry: Entry; url: string } | undefined>(undefined);
  const permitted = useRef<number | undefined>(undefined);
  useEffect(() => {
    window.history.replaceState({ [entryKey]: current.current }, "", current.current.url);
    const pop = (event: PopStateEvent) => {
      const entry = readEntry(event.state);
      const url = currentUrl();
      if (restoring.current) {
        if (entry?.session === current.current.session && entry.index === current.current.index) {
          pending.current = restoring.current;
          restoring.current = undefined;
          live.current.onBlocked(parseRoute(pending.current.url));
        } else if (entry?.session === current.current.session) {
          restoring.current = { entry, url };
          window.history.go(current.current.index - entry.index);
        }
        return;
      }
      const before = parseRoute(current.current.url);
      const after = parseRoute(url);
      if (
        before.kind !== "invalid" &&
        after.kind !== "invalid" &&
        buildRoute(before) === buildRoute(after)
      ) {
        const focusEntry = entry?.session === current.current.session ? entry : current.current;
        current.current = {
          ...focusEntry,
          index:
            focusEntry.index +
            (focusEntry.index === current.current.index && url !== current.current.url ? 1 : 0),
          url,
        };
        window.history.replaceState({ [entryKey]: current.current }, "", url);
        return;
      }
      if (
        entry?.session === current.current.session &&
        live.current.blocked &&
        permitted.current !== entry.index &&
        url !== current.current.url
      ) {
        if (entry.index === current.current.index) {
          pending.current = { entry, url };
          window.history.replaceState({ [entryKey]: current.current }, "", current.current.url);
          live.current.onBlocked(parseRoute(url));
          return;
        }
        restoring.current = { entry, url };
        window.history.go(current.current.index - entry.index);
        return;
      }
      permitted.current = undefined;
      pending.current = undefined;
      if (entry?.session === current.current.session) current.current = { ...entry, url };
      else {
        current.current = { session: crypto.randomUUID(), index: 0, url };
        window.history.replaceState({ [entryKey]: current.current }, "", url);
      }
      live.current.onVisit(parseRoute(url));
    };
    const unload = (event: BeforeUnloadEvent) => {
      if (live.current.blocked) event.preventDefault();
    };
    window.addEventListener("popstate", pop);
    window.addEventListener("beforeunload", unload);
    return () => {
      window.removeEventListener("popstate", pop);
      window.removeEventListener("beforeunload", unload);
    };
  }, []);
  return {
    commit(route: AppRoute, replace = false) {
      live.current.onCommit();
      const url = buildRoute(route);
      pending.current = undefined;
      if (url === current.current.url) return;
      const parsed = parseRoute(current.current.url);
      replace ||= parsed.kind !== "invalid" && buildRoute(parsed) === url;
      current.current = {
        ...current.current,
        index: current.current.index + (replace ? 0 : 1),
        url,
      };
      window.history[replace ? "replaceState" : "pushState"](
        { [entryKey]: current.current },
        "",
        url,
      );
    },
    resume() {
      const target = pending.current;
      if (!target) return false;
      pending.current = undefined;
      if (target.entry.index === current.current.index) {
        current.current = { ...target.entry, url: target.url };
        window.history.replaceState({ [entryKey]: current.current }, "", target.url);
        live.current.onVisit(parseRoute(target.url));
        return true;
      }
      permitted.current = target.entry.index;
      window.history.go(target.entry.index - current.current.index);
      return true;
    },
    stay() {
      pending.current = undefined;
    },
  };
}
