import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

const source = readFileSync(new URL("../public/assets/theme.js", import.meta.url), "utf8");
const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const bootstrap = new Function("document", "window", source);

function runBootstrap(stored: string | null, storageFailure = false) {
  const root = { dataset: {} as Record<string, string>, style: { colorScheme: "" } };
  const setAttribute = vi.fn();
  const getItem = vi.fn(() => {
    if (storageFailure) throw new Error("storage unavailable");
    return stored;
  });
  const setItem = vi.fn(() => {
    if (storageFailure) throw new Error("storage unavailable");
  });
  const documentStub = {
    documentElement: root,
    querySelector: vi.fn(() => ({ setAttribute })),
  };
  const windowStub = { localStorage: { getItem, setItem } };

  Reflect.apply(bootstrap, undefined, [documentStub, windowStub]);
  const controller = Reflect.get(windowStub, "safuTheme") as {
    current(): "dark" | "light";
    select(theme: "dark" | "light"): "dark" | "light";
  };
  return { controller, getItem, root, setAttribute, setItem };
}

describe("theme bootstrap", () => {
  it("loads the same-origin bootstrap before the application module", () => {
    const bootstrapOffset = html.indexOf('<script src="/assets/theme.js"></script>');
    const applicationOffset = html.indexOf('<script type="module" src="/src/main.tsx"></script>');

    expect(bootstrapOffset).toBeGreaterThan(-1);
    expect(applicationOffset).toBeGreaterThan(bootstrapOffset);
  });

  it("sets dark before the app starts when no explicit theme exists", () => {
    const result = runBootstrap(null);

    expect(result.root.dataset.theme).toBe("dark");
    expect(result.root.style.colorScheme).toBe("dark");
    expect(result.setAttribute).toHaveBeenCalledWith("content", "#0d1713");
    expect(result.controller.current()).toBe("dark");
  });

  it("restores and persists only explicit themes", () => {
    const result = runBootstrap("light");

    expect(result.controller.current()).toBe("light");
    expect(result.controller.select("dark")).toBe("dark");
    expect(result.setItem).toHaveBeenCalledWith("safu.theme", "dark");
    expect(result.root.dataset.theme).toBe("dark");
  });

  it("rejects unknown persisted values in favor of the dark default", () => {
    const result = runBootstrap("system");

    expect(result.controller.current()).toBe("dark");
    expect(result.root.dataset.theme).toBe("dark");
    expect(result.setItem).not.toHaveBeenCalled();
  });

  it("remains usable when browser storage is unavailable", () => {
    const result = runBootstrap("light", true);

    expect(result.getItem).toHaveBeenCalledTimes(1);
    expect(result.controller.current()).toBe("dark");
    expect(result.controller.select("light")).toBe("light");
    expect(result.root.dataset.theme).toBe("light");
  });
});
