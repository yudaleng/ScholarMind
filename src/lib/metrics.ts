import type { MetricDefinition } from "@/types/ipc";

export interface MetricCategoryGroup {
  category: string;
  categoryLabel: string;
  items: MetricDefinition[];
}

const CATEGORY_ORDER = ["international", "china", "domestic_core", "university"];

export function groupMetricsByCategory(
  catalog: MetricDefinition[],
  searchQuery = "",
): MetricCategoryGroup[] {
  const q = searchQuery.trim().toLowerCase();
  const filtered = q
    ? catalog.filter(
        (m) =>
          m.key.toLowerCase().includes(q) ||
          m.label.toLowerCase().includes(q) ||
          m.categoryLabel.toLowerCase().includes(q),
      )
    : catalog;

  const grouped = new Map<string, MetricCategoryGroup>();
  for (const item of filtered) {
    const existing = grouped.get(item.category);
    if (existing) {
      existing.items.push(item);
    } else {
      grouped.set(item.category, {
        category: item.category,
        categoryLabel: item.categoryLabel,
        items: [item],
      });
    }
  }

  return Array.from(grouped.values()).sort((a, b) => {
    const ai = CATEGORY_ORDER.indexOf(a.category);
    const bi = CATEGORY_ORDER.indexOf(b.category);
    return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
  });
}

export function getRecommendedMetricKeys(catalog: MetricDefinition[]): string[] {
  return catalog.filter((m) => m.recommended).map((m) => m.key);
}

export function getMetricShortLabel(
  key: string,
  catalog: MetricDefinition[],
): string {
  const found = catalog.find((m) => m.key === key);
  if (!found) return key;
  switch (key) {
    case "sciif":
      return "IF";
    case "sci":
      return "JCR";
    case "sciUp":
      return "中科院";
    case "sciUpTop":
      return "Top";
    case "pku":
      return "北大";
    case "cssci":
      return "CSSCI";
    case "ccf":
      return "CCF";
    case "xdu":
      return "西电";
    default:
      return found.label;
  }
}

export function formatPauseReason(reason: string | null): string {
  switch (reason) {
    case "system_sleep":
      return "检测到系统休眠或合盖，批量任务已自动安全暂停";
    case "app_restarted":
      return "应用重启后已自动暂停未完成任务，防止静默扣费";
    case "app_restarted_during_download":
      return "上次下载过程中应用退出，已安全暂停";
    case "auth_or_quota_circuit_break":
      return "触发 401 认证失败或 402/账户余额不足熔断，已立即暂停整队";
    case "user_paused":
      return "任务已由用户手动暂停";
    case "user_closed_window":
      return "上次关闭窗口时已安全暂停任务";
    default:
      return reason || "任务已暂停";
  }
}
