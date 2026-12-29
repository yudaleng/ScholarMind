import * as React from "react";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  FileCode2,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Loader2,
  Quote,
  RefreshCw,
  Search,
  Sparkles,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import {
  getRecommendedMetricKeys,
  groupMetricsByCategory,
} from "@/lib/metrics";
import {
  buildExportColumnOptions,
  FALLBACK_RECOMMENDED_METRICS,
  normalizeReviewFilterForIpc,
  resolveExportScopeCount,
  sanitizeFileName,
} from "@/lib/reviewHelpers";
import { api } from "@/lib/tauri";
import { cn, extractErrorMessage } from "@/lib/utils";
import type {
  ExportFormat,
  ExportResultDto,
  ExportScope,
  JournalMetricsDto,
  MetricDefinition,
  ProjectPaperFilter,
  ProjectSummaryDto,
  TemplateDto,
} from "@/types/ipc";

interface ExportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  project: ProjectSummaryDto;
  filter: ProjectPaperFilter;
  filteredCount: number;
  selectedPaperIds: string[];
  initialScope?: ExportScope;
  metricCatalog: MetricDefinition[];
  boundTemplate: TemplateDto | null;
  journalMetrics?: Record<string, JournalMetricsDto>;
  hasEasyscholarKey?: boolean;
  onRefreshJournalMetrics?: () => Promise<void>;
  onOpenEasyScholarSettings?: () => void;
}

const FORMAT_OPTIONS: Array<{
  id: ExportFormat;
  label: string;
  ext: string;
  desc: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  {
    id: "xlsx",
    label: "Excel 工作簿",
    ext: ".xlsx",
    desc: "含 DOI 蓝色超链接、41 项期刊指标、标题/摘要翻译、人工修订优先与超长字段续表",
    icon: FileSpreadsheet,
  },
  {
    id: "csv",
    label: "CSV 表格",
    ext: ".csv",
    desc: "UTF-8 with BOM 编码（Windows Excel 直接打开不乱码）",
    icon: FileText,
  },
  {
    id: "ris",
    label: "RIS 引文",
    ext: ".ris",
    desc: "标准 RIS 格式（含初筛状态与备注 N1），兼容 Zotero / EndNote",
    icon: Quote,
  },
  {
    id: "bibtex",
    label: "BibTeX 引文",
    ext: ".bib",
    desc: "稳定去重 Cite Key 与 LaTeX 特殊字符转义，适合论文写作",
    icon: FileCode2,
  },
];

export function ExportDialog({
  open,
  onOpenChange,
  project,
  filter,
  filteredCount,
  selectedPaperIds,
  initialScope,
  metricCatalog,
  boundTemplate,
  journalMetrics = {},
  hasEasyscholarKey = false,
  onRefreshJournalMetrics,
  onOpenEasyScholarSettings,
}: ExportDialogProps) {
  const { pushToast } = useToast();
  const [format, setFormat] = React.useState<ExportFormat>("xlsx");
  const [scope, setScope] = React.useState<ExportScope>("filtered");
  const [exporting, setExporting] = React.useState(false);
  const [refreshingMetrics, setRefreshingMetrics] = React.useState(false);
  const [metricsExpanded, setMetricsExpanded] = React.useState(false);
  const [metricSearch, setMetricSearch] = React.useState("");
  const [lastResult, setLastResult] = React.useState<ExportResultDto | null>(
    null,
  );

  const effectiveCatalog = React.useMemo(
    () =>
      metricCatalog.length > 0 ? metricCatalog : FALLBACK_RECOMMENDED_METRICS,
    [metricCatalog],
  );

  const columnOptions = React.useMemo(
    () =>
      buildExportColumnOptions(
        project.selectedMetrics,
        effectiveCatalog,
        boundTemplate,
      ),
    [boundTemplate, effectiveCatalog, project.selectedMetrics],
  );

  const defaultCheckedSet = React.useMemo(
    () =>
      new Set(
        columnOptions.filter((c) => c.defaultChecked).map((c) => c.key),
      ),
    [columnOptions],
  );

  const [checkedCols, setCheckedCols] = React.useState<Set<string>>(
    () => new Set(defaultCheckedSet),
  );

  React.useEffect(() => {
    if (open) {
      setLastResult(null);
      setMetricSearch("");
      setMetricsExpanded(false);
      if (initialScope) {
        setScope(initialScope);
      } else if (selectedPaperIds.length > 0) {
        setScope("selected");
      } else if (filteredCount !== project.paperCount) {
        setScope("filtered");
      } else {
        setScope("all");
      }
      setCheckedCols(new Set(defaultCheckedSet));
    }
  }, [
    defaultCheckedSet,
    filteredCount,
    initialScope,
    open,
    project.paperCount,
    selectedPaperIds.length,
  ]);

  const targetCount = resolveExportScopeCount(
    scope,
    project.paperCount,
    filteredCount,
    selectedPaperIds.length,
  );

  const isTabularFormat = format === "xlsx" || format === "csv";

  const metricOptions = React.useMemo(
    () => columnOptions.filter((c) => c.group === "metrics"),
    [columnOptions],
  );
  const checkedMetricCount = React.useMemo(
    () => metricOptions.filter((m) => checkedCols.has(m.key)).length,
    [checkedCols, metricOptions],
  );

  const cachedMetricsPaperCount = React.useMemo(
    () => Object.keys(journalMetrics).length,
    [journalMetrics],
  );

  const metricCategoryGroups = React.useMemo(
    () => groupMetricsByCategory(effectiveCatalog, metricSearch),
    [effectiveCatalog, metricSearch],
  );

  const collapsedMetrics = React.useMemo(() => {
    const recSet = new Set(getRecommendedMetricKeys(effectiveCatalog));
    const projectSet = new Set(project.selectedMetrics);
    return metricOptions.filter((m) => {
      const mk = m.metricKey ?? m.key.replace(/^metric:/, "");
      return (
        checkedCols.has(m.key) ||
        projectSet.has(mk) ||
        (project.selectedMetrics.length === 0 && recSet.has(mk))
      );
    });
  }, [checkedCols, effectiveCatalog, metricOptions, project.selectedMetrics]);

  const toggleCol = (key: string) => {
    setCheckedCols((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const applyMetricSelection = (keys: string[]) => {
    setCheckedCols((prev) => {
      const next = new Set(prev);
      for (const m of metricOptions) {
        next.delete(m.key);
      }
      for (const k of keys) {
        next.add(`metric:${k}`);
      }
      return next;
    });
  };

  const handleFetchMetricsNow = async () => {
    setRefreshingMetrics(true);
    try {
      const res = await api.refreshProjectJournalMetrics(project.id, false);
      if (onRefreshJournalMetrics) {
        await onRefreshJournalMetrics();
      }
      if (res.skippedNoKey) {
        pushToast({
          title: "尚未配置 EasyScholar Key",
          description: "请先前往「设置 → 数据源」填入免费 Key 后即可拉取分区与影响因子",
          variant: "error",
        });
      } else {
        pushToast({
          title: `期刊指标拉取完成（命中缓存 ${res.cacheHits}，新查询 ${res.fetchedFromApi}）`,
          variant: "success",
        });
      }
    } catch (err) {
      pushToast({
        title: "拉取期刊指标失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    } finally {
      setRefreshingMetrics(false);
    }
  };

  const handleExport = async () => {
    if (targetCount === 0) return;
    if (isTabularFormat && checkedCols.size === 0) {
      pushToast({
        title: "请至少勾选 1 个导出列",
        variant: "error",
      });
      return;
    }

    const date = new Date().toISOString().slice(0, 10);
    const defaultBase = `${sanitizeFileName(project.name, "project")}-${date}`;
    const outputPath = await api.chooseExportSavePath(format, defaultBase);
    if (!outputPath) return;

    setExporting(true);
    try {
      const res = await api.exportProjectPapers({
        projectId: project.id,
        format,
        scope,
        filter:
          scope === "filtered"
            ? normalizeReviewFilterForIpc(filter)
            : undefined,
        selectedPaperIds: scope === "selected" ? selectedPaperIds : undefined,
        columns: isTabularFormat ? Array.from(checkedCols) : [],
        outputPath,
      });
      setLastResult(res);
      pushToast({
        title: `已导出 ${res.exportedCount} 篇文献`,
        description:
          res.continuationRows > 0
            ? `包含 ${res.continuationRows} 条超长字段续表记录`
            : res.outputPath,
        variant: "success",
      });
    } catch (err) {
      pushToast({
        title: "导出文献失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    } finally {
      setExporting(false);
    }
  };

  const handleOpenExportedFile = async () => {
    if (!lastResult) return;
    try {
      await api.openLocalFile(lastResult.outputPath);
    } catch (err) {
      pushToast({
        title: "打开文件失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    }
  };

  const nonMetricGroups: Array<{
    group: "base" | "ai" | "screening";
    title: string;
  }> = [
    { group: "base", title: "基础题录" },
    { group: "ai", title: "AI 翻译与结构化分析" },
    { group: "screening", title: "初筛与来源" },
  ];

  const showMetricsCacheHint =
    isTabularFormat &&
    checkedMetricCount > 0 &&
    project.paperCount > 0 &&
    cachedMetricsPaperCount < project.paperCount;

  const isShowingFullMetrics =
    metricsExpanded || metricSearch.trim().length > 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>多格式按需导出文献</DialogTitle>
          <DialogDescription>
            自动应用人工修订值优先覆盖 AI 原值；Excel 超过 32,767 字符的字段将线性拆入「续表」工作表，确保不截断。
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[68vh] space-y-4 overflow-y-auto pr-1">
          {/* Format selector */}
          <div className="space-y-2">
            <div className="text-xs font-semibold text-[var(--text-secondary)]">
              1. 选择导出格式
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {FORMAT_OPTIONS.map((opt) => {
                const Icon = opt.icon;
                const active = format === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => {
                      setFormat(opt.id);
                      setLastResult(null);
                    }}
                    className={cn(
                      "flex items-start gap-2.5 rounded-lg border p-3 text-left transition-colors cursor-pointer",
                      active
                        ? "border-[var(--accent-primary)] bg-[var(--accent-soft)]/50"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)]/50",
                    )}
                  >
                    <Icon
                      className={cn(
                        "mt-0.5 h-4 w-4 shrink-0",
                        active
                          ? "text-[var(--accent-primary)]"
                          : "text-[var(--text-muted)]",
                      )}
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-xs font-semibold">
                        <span>{opt.label}</span>
                        <Badge variant="outline" className="font-mono-code text-[10px]">
                          {opt.ext}
                        </Badge>
                      </div>
                      <p className="mt-0.5 text-[11px] leading-snug text-[var(--text-muted)]">
                        {opt.desc}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Scope selector */}
          <div className="space-y-2">
            <div className="text-xs font-semibold text-[var(--text-secondary)]">
              2. 选择导出范围
            </div>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  {
                    id: "all" as const,
                    label: "整个项目",
                    count: project.paperCount,
                  },
                  {
                    id: "filtered" as const,
                    label: "当前筛选结果",
                    count: filteredCount,
                  },
                  {
                    id: "selected" as const,
                    label: "当前勾选文献",
                    count: selectedPaperIds.length,
                  },
                ] satisfies Array<{
                  id: ExportScope;
                  label: string;
                  count: number;
                }>
              ).map((item) => {
                const disabled = item.count === 0;
                const active = scope === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    disabled={disabled}
                    onClick={() => setScope(item.id)}
                    className={cn(
                      "rounded-lg border px-3 py-2 text-left transition-colors",
                      disabled
                        ? "cursor-not-allowed border-[var(--border-subtle)] opacity-50"
                        : active
                          ? "cursor-pointer border-[var(--accent-primary)] bg-[var(--accent-soft)]/50"
                          : "cursor-pointer border-[var(--border-default)] hover:bg-[var(--bg-hover)]/50",
                    )}
                  >
                    <div className="text-xs font-medium">{item.label}</div>
                    <div className="mt-0.5 font-mono-code text-[11px] text-[var(--text-muted)]">
                      {item.count} 篇
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Tabular Columns Checklist */}
          {isTabularFormat && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[var(--text-secondary)]">
                  3. 自定义导出列（已选 {checkedCols.size}/{columnOptions.length}）
                </span>
                <div className="flex items-center gap-2 text-[11px]">
                  <button
                    type="button"
                    onClick={() =>
                      setCheckedCols(new Set(columnOptions.map((c) => c.key)))
                    }
                    className="text-[var(--accent-primary)] hover:underline cursor-pointer"
                  >
                    全选
                  </button>
                  <button
                    type="button"
                    onClick={() => setCheckedCols(new Set(defaultCheckedSet))}
                    className="text-[var(--text-secondary)] hover:underline cursor-pointer"
                  >
                    恢复推荐
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setCheckedCols(
                        new Set(
                          columnOptions
                            .filter(
                              (c) =>
                                c.group === "base" || c.group === "screening",
                            )
                            .map((c) => c.key),
                        ),
                      )
                    }
                    className="text-[var(--text-muted)] hover:underline cursor-pointer"
                  >
                    仅基础+初筛
                  </button>
                </div>
              </div>

              <div className="space-y-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)]/30 p-3">
                {/* Group 1: 基础题录 */}
                {nonMetricGroups.slice(0, 1).map(({ group, title }) => {
                  const items = columnOptions.filter((c) => c.group === group);
                  return (
                    <div key={group} className="space-y-1.5">
                      <div className="text-[11px] font-semibold text-[var(--text-secondary)]">
                        {title}
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {items.map((col) => (
                          <ColumnCheckboxPill
                            key={col.key}
                            label={col.label}
                            checked={checkedCols.has(col.key)}
                            onChange={() => toggleCol(col.key)}
                          />
                        ))}
                      </div>
                    </div>
                  );
                })}

                {/* Group 2: 期刊指标（分区/IF/CCF/高校） — NEVER HIDDEN */}
                <div className="space-y-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)]/70 p-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-secondary)]">
                      <span>期刊指标（分区/IF/CCF/高校）</span>
                      <Badge variant="secondary" className="text-[10px]">
                        已选 {checkedMetricCount}/{metricOptions.length}
                      </Badge>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-[11px]">
                      <button
                        type="button"
                        onClick={() =>
                          applyMetricSelection(
                            getRecommendedMetricKeys(effectiveCatalog),
                          )
                        }
                        className="inline-flex items-center gap-0.5 text-[var(--accent-primary)] hover:underline cursor-pointer"
                      >
                        <Sparkles className="h-3 w-3" />
                        推荐 6 项
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          applyMetricSelection(
                            effectiveCatalog.map((m) => m.key),
                          )
                        }
                        className="text-[var(--text-secondary)] hover:underline cursor-pointer"
                      >
                        全选 {effectiveCatalog.length} 项
                      </button>
                      <button
                        type="button"
                        onClick={() => applyMetricSelection([])}
                        className="text-[var(--text-muted)] hover:underline cursor-pointer"
                      >
                        清空
                      </button>
                      <button
                        type="button"
                        onClick={() => setMetricsExpanded((v) => !v)}
                        className="inline-flex items-center gap-0.5 font-medium text-[var(--accent-primary)] hover:underline cursor-pointer"
                      >
                        {isShowingFullMetrics ? (
                          <>
                            收起指标库
                            <ChevronUp className="h-3 w-3" />
                          </>
                        ) : (
                          <>
                            展开全部 {effectiveCatalog.length} 项指标
                            <ChevronDown className="h-3 w-3" />
                          </>
                        )}
                      </button>
                    </div>
                  </div>

                  {/* Quick search over all 41 metrics */}
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3 w-3 -translate-y-1/2 text-[var(--text-muted)]" />
                    <Input
                      value={metricSearch}
                      onChange={(e) => setMetricSearch(e.target.value)}
                      placeholder="搜索全部 41 项期刊指标（如 中科院 / JCR / sciUp / CCF / 北大 / 西电 / xdu）…"
                      className="h-7 pl-7 text-[11px]"
                    />
                  </div>

                  {!isShowingFullMetrics ? (
                    <div className="flex flex-wrap gap-1.5">
                      {collapsedMetrics.map((col) => (
                        <ColumnCheckboxPill
                          key={col.key}
                          label={col.label}
                          checked={checkedCols.has(col.key)}
                          onChange={() => toggleCol(col.key)}
                        />
                      ))}
                    </div>
                  ) : (
                    <div className="max-h-52 space-y-2.5 overflow-y-auto pr-1">
                      {metricCategoryGroups.length === 0 ? (
                        <div className="py-3 text-center text-[11px] text-[var(--text-muted)]">
                          未找到匹配的期刊指标
                        </div>
                      ) : (
                        metricCategoryGroups.map((grp) => (
                          <div key={grp.category} className="space-y-1">
                            <div className="text-[10px] font-medium text-[var(--text-muted)]">
                              {grp.categoryLabel}（{grp.items.length}）
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                              {grp.items.map((item) => {
                                const colKey = `metric:${item.key}`;
                                return (
                                  <ColumnCheckboxPill
                                    key={colKey}
                                    label={item.label}
                                    checked={checkedCols.has(colKey)}
                                    onChange={() => toggleCol(colKey)}
                                  />
                                );
                              })}
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  )}

                  {showMetricsCacheHint && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--status-warning)]/35 bg-[var(--status-warning-bg)] px-2.5 py-2 text-[11px] text-[var(--status-warning)]">
                      <div className="flex items-start gap-1.5">
                        <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        <span>
                          当前有 <strong>{cachedMetricsPaperCount}/{project.paperCount}</strong> 篇文献已命中期刊指标缓存；其余篇目需配置 EasyScholar Key 后在批跑或点击拉取指标获取。
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {hasEasyscholarKey ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-6 text-[10px]"
                            disabled={refreshingMetrics}
                            onClick={() => void handleFetchMetricsNow()}
                          >
                            {refreshingMetrics ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <RefreshCw className="h-3 w-3" />
                            )}
                            立即拉取指标
                          </Button>
                        ) : (
                          onOpenEasyScholarSettings && (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className="h-6 text-[10px]"
                              onClick={() => {
                                onOpenChange(false);
                                onOpenEasyScholarSettings();
                              }}
                            >
                              前往配置 Key
                            </Button>
                          )
                        )}
                      </div>
                    </div>
                  )}
                </div>

                {/* Group 3 & 4: AI 翻译与结构化分析, 初筛与来源 */}
                {nonMetricGroups.slice(1).map(({ group, title }) => {
                  const items = columnOptions.filter((c) => c.group === group);
                  if (items.length === 0) return null;
                  return (
                    <div key={group} className="space-y-1.5">
                      <div className="text-[11px] font-semibold text-[var(--text-secondary)]">
                        {title}
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {items.map((col) => (
                          <ColumnCheckboxPill
                            key={col.key}
                            label={col.label}
                            checked={checkedCols.has(col.key)}
                            onChange={() => toggleCol(col.key)}
                          />
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Export Success Banner */}
          {lastResult && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--status-success)]/40 bg-[var(--status-success-bg)] px-3.5 py-2.5">
              <div className="flex items-start gap-2 text-xs text-[var(--status-success)]">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                <div>
                  <div className="font-semibold">
                    导出成功（共 {lastResult.exportedCount} 篇
                    {lastResult.continuationRows > 0
                      ? `，含 ${lastResult.continuationRows} 条超长续表段`
                      : ""}
                    ）
                  </div>
                  <div className="mt-0.5 break-all font-mono-code text-[10px] opacity-90">
                    {lastResult.outputPath}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void api.revealLocalFile(lastResult.outputPath)}
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  定位文件
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => void handleOpenExportedFile()}
                >
                  打开文件
                </Button>
              </div>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
          >
            关闭
          </Button>
          <Button
            type="button"
            disabled={exporting || targetCount === 0}
            onClick={() => void handleExport()}
          >
            {exporting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Download className="h-3.5 w-3.5" />
            )}
            导出 {targetCount} 篇文献
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ColumnCheckboxPill({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: () => void;
}) {
  return (
    <label
      className={cn(
        "inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] cursor-pointer transition-colors",
        checked
          ? "border-[var(--accent-primary)]/40 bg-[var(--bg-surface)] text-[var(--text-primary)]"
          : "border-[var(--border-subtle)] text-[var(--text-muted)] opacity-75",
      )}
    >
      <input
        type="checkbox"
        checked={checked}
        onChange={onChange}
        className="h-3 w-3 accent-[var(--accent-primary)]"
      />
      <span>{label}</span>
    </label>
  );
}
