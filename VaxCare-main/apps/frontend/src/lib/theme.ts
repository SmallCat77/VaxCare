import { useState, useEffect } from "react";

export type Theme = "light" | "dark";

const THEME_KEY = "vaxcare_theme";
const THEME_EVENT = "vaxcare-theme-change";

/**
 * Reads saved theme from localStorage (defaults to light).
 */
export function getInitialTheme(): Theme {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === "dark" || saved === "light") {
      return saved;
    }
  } catch {
    // fallback
  }
  return "light";
}

/**
 * Applies the 'dark' class to the <html> documentElement and persists preference.
 */
export function applyTheme(theme: Theme) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (theme === "dark") {
    root.classList.add("dark");
  } else {
    root.classList.remove("dark");
  }
  try {
    localStorage.setItem(THEME_KEY, theme);
    window.dispatchEvent(new CustomEvent(THEME_EVENT, { detail: theme }));
  } catch {
    // ignore
  }
}

/**
 * Custom React Hook for theme management across Dashboard & workspace components.
 */
export function useTheme() {
  const [theme, setThemeState] = useState<Theme>(() => getInitialTheme());

  useEffect(() => {
    const handleStorage = (e: StorageEvent) => {
      if (e.key === THEME_KEY && (e.newValue === "dark" || e.newValue === "light")) {
        setThemeState(e.newValue);
      }
    };
    const handleCustom = (e: Event) => {
      const next = (e as CustomEvent<Theme>).detail;
      if (next === "dark" || next === "light") {
        setThemeState(next);
      }
    };
    window.addEventListener("storage", handleStorage);
    window.addEventListener(THEME_EVENT, handleCustom);
    return () => {
      window.removeEventListener("storage", handleStorage);
      window.removeEventListener(THEME_EVENT, handleCustom);
    };
  }, []);

  const toggleTheme = () => {
    const next: Theme = theme === "dark" ? "light" : "dark";
    setThemeState(next);
    applyTheme(next);
  };

  return {
    theme,
    isDark: theme === "dark",
    toggleTheme,
    setTheme: (t: Theme) => {
      setThemeState(t);
      applyTheme(t);
    },
  };
}
