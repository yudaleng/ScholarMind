import { describe, expect, it } from "vitest";

import {
  formatPlatformLabel,
  formatUpdateTimestamp,
  hasUpdateAvailable,
  isValidUpdateFeedUrl,
} from "@/lib/updater";

describe("updater helpers (M5)", () => {
  it("detects when a new release update badge should be shown", () => {
    expect(hasUpdateAvailable(null)).toBe(false);
    expect(
      hasUpdateAvailable({
        status: "unconfigured",
        currentVersion: "1.0.0",
        latestVersion: null,
        releaseName: null,
        releaseNotes: null,
        publishedAt: null,
        downloadUrl: null,
        releasePageUrl: null,
        matchedAssetName: null,
        checkedAt: null,
        message: "unconfigured",
      }),
    ).toBe(false);
    expect(
      hasUpdateAvailable({
        status: "update_available",
        currentVersion: "1.0.0",
        latestVersion: "1.1.0",
        releaseName: "ScholarMind v1.1.0",
        releaseNotes: "New features",
        publishedAt: "2026-06-01T00:00:00Z",
        downloadUrl: "https://example.org/app.dmg",
        releasePageUrl: "https://example.org/releases/v1.1.0",
        matchedAssetName: "ScholarMind_1.1.0_aarch64.dmg",
        checkedAt: 1700000000000,
        message: "发现新版本 v1.1.0",
      }),
    ).toBe(true);
  });

  it("formats platform labels, timestamps, and validates update feed URLs", () => {
    expect(formatPlatformLabel("macos", "aarch64")).toContain("macOS");
    expect(formatPlatformLabel("macos", "aarch64")).toContain("ARM64");
    expect(formatPlatformLabel("windows", "x86_64")).toBe(
      "Windows · x64 (x86_64)",
    );
    expect(formatUpdateTimestamp(null)).toBe("尚未检查");
    expect(formatUpdateTimestamp(1700000000000)).not.toBe("尚未检查");

    expect(isValidUpdateFeedUrl("")).toBe(true);
    expect(
      isValidUpdateFeedUrl(
        "https://api.github.com/repos/org/scholarmind/releases/latest",
      ),
    ).toBe(true);
    expect(isValidUpdateFeedUrl("http://127.0.0.1:8080/latest.json")).toBe(
      true,
    );
    expect(isValidUpdateFeedUrl("http://insecure.example.com/latest.json")).toBe(
      false,
    );
    expect(isValidUpdateFeedUrl("ftp://example.com/latest.json")).toBe(false);
  });
});
