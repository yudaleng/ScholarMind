import type {
  ExportScope,
  MetricDefinition,
  ProjectPaperFilter,
  ReviewSortBy,
  ScreeningStatus,
  TemplateDto,
} from "@/types/ipc";

export const DEFAULT_REVIEW_FILTER: ProjectPaperFilter = {
  keyword: "",
  sourceTypes: [],
  screeningStatuses: [],
  analysisStatuses: [],
  yearMin: null,
  yearMax: null,
  minImpactFactor: null,
  metricFilters: [],
  sortBy: "imported_at",
  sortDir: "desc",
};

export interface ScreeningStatusMeta {
  value: ScreeningStatus;
  label: string;
  shortcut: string;
  badgeVariant: "secondary" | "success" | "danger" | "warning";
}

export const SCREENING_STATUS_OPTIONS: ScreeningStatusMeta[] = [
  { value: "include", label: "纳入", shortcut: "1", badgeVariant: "success" },
  { value: "exclude", label: "排除", shortcut: "2", badgeVariant: "danger" },
  { value: "maybe", label: "待定", shortcut: "3", badgeVariant: "warning" },
  {
    value: "unreviewed",
    label: "未筛",
    shortcut: "0",
    badgeVariant: "secondary",
  },
];

export function getScreeningMeta(status: string): ScreeningStatusMeta {
  return (
    SCREENING_STATUS_OPTIONS.find((opt) => opt.value === status) ?? {
      value: "unreviewed",
      label: "未筛",
      shortcut: "0",
      badgeVariant: "secondary",
    }
  );
}

export const ANALYSIS_STATUS_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "succeeded", label: "已成功" },
  { value: "reused_cache", label: "缓存复用" },
  { value: "failed", label: "失败" },
  { value: "unknown_billed", label: "结果未知 · 可能已计费" },
  { value: "running", label: "运行中" },
  { value: "pending", label: "待分析" },
];

export const REVIEW_SORT_OPTIONS: Array<{ value: ReviewSortBy; label: string }> =
  [
    { value: "imported_at", label: "导入时间" },
    { value: "year", label: "发表年份" },
    { value: "impact_factor", label: "影响因子 (IF)" },
    { value: "title", label: "标题" },
    { value: "screening_status", label: "初筛状态" },
    { value: "analysis_status", label: "分析状态" },
  ];

export function countActiveReviewFilters(filter: ProjectPaperFilter): number {
  let count = 0;
  if (filter.keyword && filter.keyword.trim().length > 0) count += 1;
  if (filter.sourceTypes && filter.sourceTypes.length > 0) count += 1;
  if (filter.screeningStatuses && filter.screeningStatuses.length > 0) count += 1;
  if (filter.analysisStatuses && filter.analysisStatuses.length > 0) count += 1;
  if (filter.yearMin !== null && filter.yearMin !== undefined) count += 1;
  if (filter.yearMax !== null && filter.yearMax !== undefined) count += 1;
  if (filter.minImpactFactor !== null && filter.minImpactFactor !== undefined) {
    count += 1;
  }
  if (
    filter.metricFilters &&
    filter.metricFilters.some((m) => m.key.trim() && m.query.trim())
  ) {
    count += 1;
  }
  return count;
}

export function normalizeReviewFilterForIpc(
  filter: ProjectPaperFilter,
): ProjectPaperFilter {
  const cleanedMetricFilters = (filter.metricFilters ?? []).filter(
    (m) => m.key.trim().length > 0 && m.query.trim().length > 0,
  );
  return {
    keyword: filter.keyword?.trim() ? filter.keyword.trim() : undefined,
    sourceTypes: filter.sourceTypes ?? [],
    screeningStatuses: filter.screeningStatuses ?? [],
    analysisStatuses: filter.analysisStatuses ?? [],
    yearMin:
      typeof filter.yearMin === "number" && Number.isFinite(filter.yearMin)
        ? filter.yearMin
        : null,
    yearMax:
      typeof filter.yearMax === "number" && Number.isFinite(filter.yearMax)
        ? filter.yearMax
        : null,
    minImpactFactor:
      typeof filter.minImpactFactor === "number" &&
      Number.isFinite(filter.minImpactFactor)
        ? filter.minImpactFactor
        : null,
    metricFilters: cleanedMetricFilters,
    sortBy: filter.sortBy ?? "imported_at",
    sortDir: filter.sortDir ?? "desc",
  };
}

/**
 * Returns true if the keyboard event originated from an editable element or dialog overlay,
 * so single-key screening shortcuts (`j/k/1/2/3/0`) never interfere with typing or modals.
 */
export function isEditableEventTarget(target: EventTarget | null): boolean {
  // P2-7: Block background table screening shortcuts whenever any modal/dialog is open
  if (
    typeof document !== "undefined" &&
    document.querySelector('[role="dialog"], [role="alertdialog"]')
  ) {
    return true;
  }
  if (!target || typeof target !== "object") return false;
  const el = target as HTMLElement;
  const tag = (el.tagName || "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  if (el.isContentEditable) {
    return true;
  }
  if (typeof el.getAttribute === "function") {
    const ce = el.getAttribute("contenteditable");
    if (ce === "" || ce === "true" || ce === "plaintext-only") {
      return true;
    }
  }
  if (typeof el.closest === "function") {
    if (
      el.closest(
        'input, textarea, select, [contenteditable="true"], [role="dialog"], [role="alertdialog"]',
      )
    ) {
      return true;
    }
  }
  return false;
}

export interface ExportColumnOption {
  key: string;
  label: string;
  group: "base" | "screening" | "metrics" | "ai";
  defaultChecked: boolean;
  category?: string;
  categoryLabel?: string;
  metricKey?: string;
}

export const FALLBACK_RECOMMENDED_METRICS: MetricDefinition[] = [
  {
    key: "sciif",
    label: "SCI 影响因子 (IF)",
    category: "international",
    categoryLabel: "国际标准",
    recommended: true,
  },
  {
    key: "sci",
    label: "JCR 分区",
    category: "international",
    categoryLabel: "国际标准",
    recommended: true,
  },
  {
    key: "sciUp",
    label: "中科院升级版大类",
    category: "china",
    categoryLabel: "中国标准",
    recommended: true,
  },
  {
    key: "pku",
    label: "北大核心",
    category: "domestic_core",
    categoryLabel: "国内核心",
    recommended: true,
  },
  {
    key: "ccf",
    label: "CCF 推荐等级",
    category: "international",
    categoryLabel: "国际标准",
    recommended: true,
  },
  {
    key: "esi",
    label: "ESI 学科",
    category: "international",
    categoryLabel: "国际标准",
    recommended: true,
  },
];

export function buildExportColumnOptions(
  selectedMetrics: string[],
  metricCatalog: MetricDefinition[],
  boundTemplate: TemplateDto | null,
): ExportColumnOption[] {
  const effectiveCatalog =
    metricCatalog.length > 0 ? metricCatalog : FALLBACK_RECOMMENDED_METRICS;
  const catalogMap = new Map(effectiveCatalog.map((m) => [m.key, m]));
  const recommendedKeys = effectiveCatalog
    .filter((m) => m.recommended)
    .map((m) => m.key);
  const defaultMetricSet = new Set(
    selectedMetrics.length > 0
      ? selectedMetrics
      : recommendedKeys.length > 0
        ? recommendedKeys
        : FALLBACK_RECOMMENDED_METRICS.map((m) => m.key),
  );

  const options: ExportColumnOption[] = [
    { key: "title", label: "标题（含 DOI 超链接）", group: "base", defaultChecked: true },
    { key: "authors", label: "作者", group: "base", defaultChecked: true },
    { key: "journal", label: "期刊", group: "base", defaultChecked: true },
    { key: "publication_year", label: "发表年份", group: "base", defaultChecked: true },
    { key: "doi", label: "DOI", group: "base", defaultChecked: true },
    { key: "pmid", label: "PMID", group: "base", defaultChecked: true },
    { key: "abstract_text", label: "摘要", group: "base", defaultChecked: true },
    { key: "screening_status", label: "初筛状态", group: "screening", defaultChecked: true },
    { key: "screening_note", label: "初筛备注", group: "screening", defaultChecked: true },
    { key: "source_type", label: "数据来源", group: "screening", defaultChecked: true },
  ];

  // Always expose full EasyScholar catalog so metrics group is NEVER hidden even when selectedMetrics is empty.
  const emittedMetricKeys = new Set<string>();
  for (const key of selectedMetrics) {
    if (emittedMetricKeys.has(key)) continue;
    emittedMetricKeys.add(key);
    const meta = catalogMap.get(key);
    options.push({
      key: `metric:${key}`,
      label: meta?.label ?? key,
      group: "metrics",
      defaultChecked: true,
      category: meta?.category,
      categoryLabel: meta?.categoryLabel,
      metricKey: key,
    });
  }
  for (const meta of effectiveCatalog) {
    if (emittedMetricKeys.has(meta.key)) continue;
    emittedMetricKeys.add(meta.key);
    options.push({
      key: `metric:${meta.key}`,
      label: meta.label,
      group: "metrics",
      defaultChecked: defaultMetricSet.has(meta.key),
      category: meta.category,
      categoryLabel: meta.categoryLabel,
      metricKey: meta.key,
    });
  }

  // AI translation & structured analysis columns (translations default ON)
  options.push(
    { key: "meta:title_zh", label: "标题翻译（中文）", group: "ai", defaultChecked: true },
    { key: "meta:abstract_zh", label: "摘要翻译（中文）", group: "ai", defaultChecked: true },
    { key: "ai_status", label: "AI分析状态", group: "ai", defaultChecked: true },
    { key: "ai_raw", label: "AI原始分析", group: "ai", defaultChecked: true },
  );

  for (const field of boundTemplate?.fields ?? []) {
    options.push({
      key: `ai:${field.key}`,
      label: field.label,
      group: "ai",
      defaultChecked: true,
    });
  }

  return options;
}

export function resolveExportScopeCount(
  scope: ExportScope,
  totalCount: number,
  filteredCount: number,
  selectedCount: number,
): number {
  if (scope === "all") return totalCount;
  if (scope === "filtered") return filteredCount;
  return selectedCount;
}

export function sanitizeFileName(raw: string, fallback = "scholarmind"): string {
  const cleaned = raw
    .trim()
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return cleaned.length > 0 ? cleaned.slice(0, 60) : fallback;
}
