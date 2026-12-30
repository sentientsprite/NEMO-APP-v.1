export const THEME_STORAGE_KEY = "lll-crm-theme";

export type CrmTheme = "light" | "dark";

export function isCrmTheme(value: string | null | undefined): value is CrmTheme {
  return value === "light" || value === "dark";
}

export function readStoredTheme(): CrmTheme {
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY);
    return isCrmTheme(stored) ? stored : "light";
  } catch {
    return "light";
  }
}

export function applyTheme(theme: CrmTheme) {
  const root = document.documentElement;
  root.classList.toggle("dark", theme === "dark");
  root.style.colorScheme = theme;
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    /* storage unavailable */
  }
}
