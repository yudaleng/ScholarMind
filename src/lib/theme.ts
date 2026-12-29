import type { ThemePreference } from "@/types/ipc";

const STORAGE_KEY = "scholarmind:color-scheme";

export function getSystemColorScheme(): "light" | "dark" {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return "light";
  }
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function resolveEffectiveScheme(pref: ThemePreference): "light" | "dark" {
  if (pref === "light" || pref === "dark") return pref;
  return getSystemColorScheme();
}

export function applyThemePreference(pref: ThemePreference): void {
  if (typeof document === "undefined") return;
  const metaContent = pref === "system" ? "light dark" : pref;
  let meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  if (!meta) {
    meta = document.createElement("meta");
    meta.name = "color-scheme";
    document.head.appendChild(meta);
  }
  meta.content = metaContent;

  // P1-3: Synchronize data-theme attribute for full compatibility across macOS 12-14.4 & Ubuntu 22.04 WebView
  if (pref === "system") {
    delete document.documentElement.dataset.theme;
  } else {
    document.documentElement.dataset.theme = pref;
  }

  try {
    if (pref === "system") {
      localStorage.removeItem(STORAGE_KEY);
    } else {
      localStorage.setItem(STORAGE_KEY, pref);
    }
  } catch {
    // Storage may be unavailable in restricted contexts; theme still applies via meta.
  }
}

export function readStoredThemePreference(): ThemePreference {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored === "light" || stored === "dark") return stored;
  } catch {
    // Ignore storage read failure
  }
  return "system";
}

/**
 * Computes the next theme preference for a compact two-state sidebar toggle:
 * - Target is always the opposite of the currently rendered scheme.
 * - If target matches the current system preference, revert to "system" (undo override).
 * - Otherwise pin target explicitly ("light" or "dark").
 */
export function computeQuickToggleTheme(
  currentPref: ThemePreference,
  systemScheme: "light" | "dark" = getSystemColorScheme(),
): ThemePreference {
  const rendered = currentPref === "system" ? systemScheme : currentPref;
  const target: "light" | "dark" = rendered === "dark" ? "light" : "dark";
  return target === systemScheme ? "system" : target;
}
