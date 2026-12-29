import type { UpdateCheckResult } from "@/types/ipc";

export function hasUpdateAvailable(
  result: UpdateCheckResult | null | undefined,
): result is UpdateCheckResult & { latestVersion: string } {
  return Boolean(
    result &&
      result.status === "update_available" &&
      result.latestVersion &&
      result.latestVersion.trim().length > 0,
  );
}

export function formatPlatformLabel(os: string, arch: string): string {
  const osLabel =
    os === "macos"
      ? "macOS"
      : os === "windows"
        ? "Windows"
        : os === "linux"
          ? "Linux"
          : os;
  const archLabel =
    arch === "aarch64"
      ? "Apple Silicon / ARM64 (aarch64)"
      : arch === "x86_64"
        ? "x64 (x86_64)"
        : arch;
  return `${osLabel} · ${archLabel}`;
}

export function formatUpdateTimestamp(tsMs: number | null | undefined): string {
  if (!tsMs || !Number.isFinite(tsMs)) return "尚未检查";
  try {
    return new Date(tsMs).toLocaleString("zh-CN", {
      hour12: false,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "尚未检查";
  }
}

export function isValidUpdateFeedUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true; // empty = disabled / local dev
  return (
    trimmed.startsWith("https://") ||
    trimmed.startsWith("http://127.0.0.1") ||
    trimmed.startsWith("http://localhost")
  );
}
