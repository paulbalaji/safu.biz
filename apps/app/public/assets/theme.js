(() => {
  const root = document.documentElement;
  const key = "safu.theme";
  const colors = { dark: "#0d1713", light: "#17372e" };

  const apply = (theme, persist) => {
    root.dataset.theme = theme;
    root.style.colorScheme = theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", colors[theme]);
    if (persist) {
      try {
        window.localStorage.setItem(key, theme);
      } catch {
        // The selected theme remains active for this document when storage is unavailable.
      }
    }
    return theme;
  };

  let initial = "dark";
  try {
    const stored = window.localStorage.getItem(key);
    if (stored === "light" || stored === "dark") initial = stored;
  } catch {
    // Dark is the product default, independent of browser or operating-system preference.
  }
  apply(initial, false);
  Object.defineProperty(window, "safuTheme", {
    configurable: false,
    enumerable: false,
    writable: false,
    value: Object.freeze({
      current: () => (root.dataset.theme === "light" ? "light" : "dark"),
      select: (theme) => apply(theme === "light" ? "light" : "dark", true),
    }),
  });
})();
