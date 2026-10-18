import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { currentTheme, selectTheme, type Theme } from "../src/theme.js";

beforeEach(() => {
  vi.stubGlobal("document", {
    documentElement: { dataset: {}, style: { colorScheme: "" } },
  });
  vi.stubGlobal("window", {});
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("browser theme selection", () => {
  it("delegates explicit selection to the bootstrap controller", () => {
    let selected: Theme = "dark";
    const select = vi.fn((theme: Theme) => {
      selected = theme;
      return theme;
    });
    window.safuTheme = { current: () => selected, select };

    expect(currentTheme()).toBe("dark");
    expect(selectTheme("light")).toBe("light");
    expect(select).toHaveBeenCalledTimes(1);
    expect(select).toHaveBeenCalledWith("light");
    expect(currentTheme()).toBe("light");
  });

  it("stays usable with the dark default when the bootstrap controller is unavailable", () => {
    delete window.safuTheme;

    expect(currentTheme()).toBe("dark");
    expect(selectTheme("light")).toBe("light");
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(document.documentElement.style.colorScheme).toBe("light");
  });
});
