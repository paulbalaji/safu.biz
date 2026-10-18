export type Theme = "dark" | "light";

interface ThemeController {
  current(): Theme;
  select(theme: Theme): Theme;
}

declare global {
  interface Window {
    safuTheme?: ThemeController;
  }
}

export function currentTheme(): Theme {
  return (
    window.safuTheme?.current() ??
    (document.documentElement.dataset.theme === "light" ? "light" : "dark")
  );
}

export function selectTheme(theme: Theme): Theme {
  if (window.safuTheme) return window.safuTheme.select(theme);
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
  return theme;
}
