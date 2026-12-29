import { describe, expect, it } from "vitest";

import {
  applyThemePreference,
  computeQuickToggleTheme,
  readStoredThemePreference,
} from "@/lib/theme";

describe("theme utilities", () => {
  it("computes two-state sidebar toggle without pinning system default", () => {
    // OS is light, currently following system -> pins dark
    expect(computeQuickToggleTheme("system", "light")).toBe("dark");
    // OS is light, currently pinned dark -> reverts to system (not explicit light)
    expect(computeQuickToggleTheme("dark", "light")).toBe("system");
    // OS changed to dark while user had pinned dark -> toggling switches to light
    expect(computeQuickToggleTheme("dark", "dark")).toBe("light");
    // OS is dark, currently pinned light -> reverts to system
    expect(computeQuickToggleTheme("light", "dark")).toBe("system");
  });

  it("syncs meta color-scheme and localStorage cleanly", () => {
    applyThemePreference("dark");
    expect(
      document
        .querySelector<HTMLMetaElement>('meta[name="color-scheme"]')
        ?.getAttribute("content"),
    ).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(readStoredThemePreference()).toBe("dark");

    applyThemePreference("system");
    expect(
      document
        .querySelector<HTMLMetaElement>('meta[name="color-scheme"]')
        ?.getAttribute("content"),
    ).toBe("light dark");
    expect(document.documentElement.dataset.theme).toBeUndefined();
    expect(readStoredThemePreference()).toBe("system");
  });
});
