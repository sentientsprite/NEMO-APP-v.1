"use client";

import { useEffect, useState } from "react";

import { applyTheme, readStoredTheme, type CrmTheme } from "@/lib/theme";

export function ThemeToggle() {
  const [theme, setTheme] = useState<CrmTheme>("light");

  useEffect(() => {
    const stored = readStoredTheme();
    setTheme(stored);
    applyTheme(stored);
  }, []);

  function toggle() {
    const next: CrmTheme = theme === "dark" ? "light" : "dark";
    setTheme(next);
    applyTheme(next);
  }

  return (
    <button
      type="button"
      onClick={toggle}
      aria-pressed={theme === "dark"}
      aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
      className="min-h-[44px] rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-800"
    >
      {theme === "dark" ? "Light mode" : "Dark mode"}
    </button>
  );
}
