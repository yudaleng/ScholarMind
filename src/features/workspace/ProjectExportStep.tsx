import * as React from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  FolderOpen,
  Loader2,
  PackageCheck,
  RefreshCw,
  Search,
  ShieldCheck,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import {
  buildExportColumnOptions,
  loadExportPrefs,
  normalizeReviewFilterForIpc,
  resolveExportScopeCount,
  sanitizeFileName,
  saveExportPrefs,
} from "@/lib/reviewHelpers";
import { api } from "@/lib/tauri";
import { cn, extractErrorMessage } from "@/lib/utils";
import { useAppStore } from "@/stores/useAppStore";
import { useProjectStore } from "@/stores/useProjectStore";
import type {
  ExportFormat,
  ExportResultDto,
  ExportScope,
} from "@/types/ipc";

const FORMAT_OPTIONS: Array<{
  value: ExportFormat;
  label: string;
  desc: string;
}> = [
  {
    value: "xlsx",
    label: "Excel (.xlsx)",
    desc: "含自动换行、DOI 超链接、长摘要自动续行与多维指标列",
  },
  {
    value: "csv",
    label: "CSV (.csv)",
    desc: "UTF-8 BOM 编码，兼容 Excel / R / Python 数据分析",
  },
  {
    value: "ris",
    label: "RIS (.ris)",
    desc: "标准引文格式，可直导 EndNote / Zotero / NoteExpress",
  },
  {
    value: "bibtex",
    label: "BibTeX (.bib)",
    desc: "LaTeX / Overleaf 论文写作标准参考文献格式",
  },
];

export function ProjectExportStep() {
  const { metricCatalog, settings, openSettingsTab } = useAppStore();
  const {
    projectDetail,
    papers,
    reviewFilter,
    selectedPaperIds,
    journalMetrics,
    refreshJournalMetrics,
  } = useProjectStore();
  const { pushToast } = useToast();

  const project = projectDetail?.project ?? null;
  const boundTemplate = projectDetail?.boundTemplate ?? null;

  const columnOptions = React.useMemo(
    () =>
      buildExportColumnOptions(
        project?.selectedMetrics ?? [],
        metricCatalog,
        boundTemplate,
      ),
    [project?.selectedMetrics, metricCatalog, boundTemplate],
  );

  const templateKey = boundTemplate?.id ?? "__no_template__";

  const computeEffectiveColumns = React.useCallback(
    (
      opts: ReturnType<typeof buildExportColumnOptions>,
      tplKey: string,
    ): string[] => {
      const validSet = new Set(opts.map((o) => o.key));
      const saved = loadExportPrefs();
      if (!saved) {
        return opts.filter((o) => o.defaultChecked).map((o) => o.key);
      }

      // P2-6: Filter stored common columns against current valid options, and isolate `ai:*` columns per template
      const storedCommon = (saved.selectedColumns ?? []).filter(
        (k) => validSet.has(k) && !k.startsWith("ai:"),
      );
      const baseCommon =
        storedCommon.length > 0
          ? storedCommon
          : opts
              .filter((o) => o.defaultChecked && !o.key.startsWith("ai:"))
              .map((o) => o.key);

      const templateAiOptions = opts.filter((o) => o.key.startsWith("ai:"));
      const savedTplAi = saved.selectedAiByTemplate?.[tplKey];
      const baseAi =
        savedTplAi !== undefined
          ? savedTplAi.filter((k) => validSet.has(k))
          : templateAiOptions
              .filter((o) => o.defaultChecked)
              .map((o) => o.key);

      return Array.from(new Set([...baseCommon, ...baseAi]));
    },
    [],
  );

  // Restore saved format & columns preference from localStorage
  const [format, setFormat] = React.useState<ExportFormat>(
    () => loadExportPrefs()?.format ?? "xlsx",
  );
  const [scope, setScope] = React.useState<ExportScope>(() =>
    selectedPaperIds.length > 0 ? "selected" : "all",
  );
  const [selectedColumns, setSelectedColumns] = React.useState<string[]>(() =>
    computeEffectiveColumns(columnOptions, templateKey),
  );

  const [metricsExpanded, setMetricsExpanded] = React.useState(false);
  const [metricSearch, setMetricSearch] = React.useState("");

  const [exporting, setExporting] = React.useState(false);
  const [exportResult, setExportResult] =
    React.useState<ExportResultDto | null>(null);
  const [refreshingMetrics, setRefreshingMetrics] = React.useState(false);
  const [exportingBundle, setExportingBundle] = React.useState(false);

  // Re-sync selected columns cleanly when switching projects/templates or when catalog finishes loading (P2-6)
  const optionsSignature = React.useMemo(
    () => `${templateKey}:${columnOptions.map((c) => c.key).join(",")}`,
    [templateKey, columnOptions],
  );
  const prevSigRef = React.useRef(optionsSignature);
  React.useEffect(() => {
    if (prevSigRef.current === optionsSignature) return;
    prevSigRef.current = optionsSignature;
    setSelectedColumns(computeEffectiveColumns(columnOptions, templateKey));
  }, [optionsSignature, columnOptions, templateKey, computeEffectiveColumns]);

  const persistPrefs = React.useCallback(
    (nextFormat: ExportFormat, nextCols: string[]) => {
      const prev = loadExportPrefs() ?? {};
      const nextCommon = nextCols.filter((k) => !k.startsWith("ai:"));
      const nextAi = nextCols.filter((k) => k.startsWith("ai:"));
      saveExportPrefs({
        format: nextFormat,
        selectedColumns: nextCommon,
        selectedAiByTemplate: {
          ...(prev.selectedAiByTemplate ?? {}),
          [templateKey]: nextAi,
        },
      });
    },
    [templateKey],
  );

  const handleSelectFormat = (next: ExportFormat) => {
    setFormat(next);
    persistPrefs(next, selectedColumns);
  };

  const updateSelectedColumns = (next: string[]) => {
    setSelectedColumns(next);
    persistPrefs(format, next);
  };

  const toggleColumn = (key: string) => {
    const next = selectedColumns.includes(key)
      ? selectedColumns.filter((k) => k !== key)
      : [...selectedColumns, key];
    updateSelectedColumns(next);
  };

  if (!project) return null;

  const targetCount = resolveExportScopeCount(
    scope,
    project.paperCount,
    papers.length,
    selectedPaperIds.length,
  );
  const isTabular = format === "xlsx" || format === "csv";

  const selectedMetricColKeys = selectedColumns.filter((k) =>
    k.startsWith("metric:"),
  );
  const cachedJournalsCount = Object.keys(journalMetrics).length;
  const needsMetricsFetch =
    isTabular &&
    selectedMetricColKeys.length > 0 &&
    project.paperCount > 0 &&
    cachedJournalsCount === 0;

  const baseCols = columnOptions.filter((c) => c.group === "base");
  const screeningCols = columnOptions.filter((c) => c.group === "screening");
  const metricCols = columnOptions.filter((c) => c.group === "metrics");
  const aiCols = columnOptions.filter((c) => c.group === "ai");

  const filteredMetricCols = metricSearch.trim()
    ? metricCols.filter(
        (m) =>
          m.label.toLowerCase().includes(metricSearch.trim().toLowerCase()) ||
          (m.metricKey ?? "")
            .toLowerCase()
            .includes(metricSearch.trim().toLowerCase()),
      )
    : metricCols;

  const displayedMetricCols =
    metricsExpanded || metricSearch.trim().length > 0
      ? filteredMetricCols
      : filteredMetricCols.slice(0, 8);

  const handleQuickFetchMetrics = async () => {
    setRefreshingMetrics(true);
    try {
      const res = await api.refreshProjectJournalMetrics(project.id, false);
      // M3: Sync both journalMetrics cache and table rows
      await refreshJournalMetrics(project.id);
      if (res.skippedNoKey) {
        pushToast({
          title: "未配置 EasyScholar Secret Key",
          description: "请先前往「设置 → 数据源与指标」配置 Key。",
          variant: "error",
        });
      } else {
        pushToast({
          title: "期刊指标拉取完成",
          description: `缓存命中 ${res.cacheHits} · 新查询 ${res.fetchedFromApi} · 未匹配 ${res.failedOrMissing}`,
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
    if (targetCount === 0) {
      pushToast({ title: "当前导出范围没有文献", variant: "error" });
      return;
    }
    setExporting(true);
    setExportResult(null);
    try {
      const baseName = sanitizeFileName(project.name);
      const outputPath = await api.chooseExportSavePath(format, baseName);
      if (!outputPath) {
        setExporting(false);
        return;
      }
      const res = await api.exportProjectPapers({
        projectId: project.id,
        format,
        scope,
        filter:
          scope === "filtered" || scope === "selected"
            ? normalizeReviewFilterForIpc(reviewFilter)
            : undefined,
        selectedPaperIds: scope === "selected" ? selectedPaperIds : undefined,
        columns: isTabular ? selectedColumns : undefined,
        outputPath,
      });
      setExportResult(res);
      pushToast({
        title: `导出成功：共 ${res.exportedCount} 篇文献`,
        description: res.outputPath,
        variant: "success",
      });
    } catch (err) {
      pushToast({
        title: "导出失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    } finally {
      setExporting(false);
    }
  };

  const handleExportProjectBundle = async () => {
    setExportingBundle(true);
    try {
      const baseName = sanitizeFileName(project.name);
      const outputPath = await api.chooseBackupSavePath(baseName);
      if (!outputPath) {
        setExportingBundle(false);
        return;
      }
      const res = await api.exportProjectBundle(project.id, outputPath);
      pushToast({
        title: "单项目分享包导出成功",
        description: `已打包 ${res.counts.papers} 篇文献、${res.counts.analysisResults} 条分析结果（不含任何密钥）。`,
        variant: "success",
      });
    } catch (err) {
      pushToast({
        title: "导出项目包失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    } finally {
      setExportingBundle(false);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto px-6 py-5">
      <div className="mx-auto max-w-6xl space-y-5">
        <div>
          <h2 className="text-base font-semibold tracking-tight">
            步骤 4 · 导出与分享
          </h2>
          <p className="mt-0.5 text-xs text-[var(--text-muted)]">
            将当前项目的文献、双语译文、41 项期刊指标与 AI 结构化结论导出为 Excel/CSV/RIS/BibTeX，或打包为无密钥项目包分享给协作者。
          </p>
        </div>

        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          {/* Left 8 cols: Structured Data Export */}
          <Card className="lg:col-span-8">
            <CardHeader>
              <CardTitle>导出文献与结构化分析表</CardTitle>
              <CardDescription>
                自动记忆你上次使用的导出格式与列勾选偏好
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-5">
              {/* Format Cards */}
              <div className="space-y-2">
                <div className="text-xs font-semibold">1. 选择导出格式</div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {FORMAT_OPTIONS.map((opt) => {
                    const active = format === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => handleSelectFormat(opt.value)}
                        className={cn(
                          "rounded-lg border p-3 text-left transition-colors cursor-pointer",
                          active
                            ? "border-[var(--accent-primary)] bg-[var(--accent-soft)]/50"
                            : "border-[var(--border-default)] hover:bg-[var(--bg-hover)]/50",
                        )}
                      >
                        <div className="text-xs font-semibold">{opt.label}</div>
                        <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                          {opt.desc}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Scope Selector */}
              <div className="space-y-2">
                <div className="text-xs font-semibold">2. 选择导出范围</div>
                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      ["all", "整项目全部", project.paperCount],
                      ["filtered", "当前筛选结果", papers.length],
                      ["selected", "当前已勾选", selectedPaperIds.length],
                    ] as const
                  ).map(([val, label, count]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setScope(val)}
                      className={cn(
                        "flex items-center justify-between rounded-md border px-3 py-2 text-xs transition-colors cursor-pointer",
                        scope === val
                          ? "border-[var(--accent-primary)] bg-[var(--accent-soft)]/50 font-medium"
                          : "border-[var(--border-default)] hover:bg-[var(--bg-hover)]/50",
                      )}
                    >
                      <span>{label}</span>
                      <Badge variant="outline" className="font-mono-code text-[10px]">
                        {count}
                      </Badge>
                    </button>
                  ))}
                </div>
              </div>

              {/* Column Selector (for Excel / CSV) */}
              {isTabular && (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs font-semibold">
                      3. 自定义导出列（已选 {selectedColumns.length} 列）
                    </div>
                    <div className="flex items-center gap-2 text-[11px]">
                      <button
                        type="button"
                        onClick={() =>
                          updateSelectedColumns(
                            columnOptions.map((c) => c.key),
                          )
                        }
                        className="text-[var(--accent-primary)] hover:underline cursor-pointer"
                      >
                        全选
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          updateSelectedColumns(
                            columnOptions
                              .filter((c) => c.defaultChecked)
                              .map((c) => c.key),
                          )
                        }
                        className="text-[var(--text-muted)] hover:underline cursor-pointer"
                      >
                        恢复推荐
                      </button>
                    </div>
                  </div>

                  {/* Uncached Metrics Warning */}
                  {needsMetricsFetch && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--status-warning)]/35 bg-[var(--status-warning-bg)] px-3 py-2 text-xs">
                      <div className="flex items-center gap-2 text-[var(--status-warning)]">
                        <AlertTriangle className="h-4 w-4 shrink-0" />
                        <span>
                          已勾选 {selectedMetricColKeys.length} 项期刊指标列，但当前项目尚未缓存期刊指标。
                        </span>
                      </div>
                      {settings.hasEasyscholarKey ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-7 text-xs"
                          disabled={refreshingMetrics}
                          onClick={() => void handleQuickFetchMetrics()}
                        >
                          {refreshingMetrics ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <RefreshCw className="h-3 w-3" />
                          )}
                          立即拉取期刊指标
                        </Button>
                      ) : (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-7 text-xs"
                          onClick={() => openSettingsTab("datasources")}
                        >
                          去配 EasyScholar Key
                        </Button>
                      )}
                    </div>
                  )}

                  {/* Base & Screening */}
                  <ColumnGroup
                    title="基础题录与来源"
                    options={[...baseCols, ...screeningCols]}
                    selected={selectedColumns}
                    onToggle={toggleColumn}
                  />

                  {/* AI & Bilingual Translation */}
                  <ColumnGroup
                    title="中文译文与 AI 结构化字段"
                    options={aiCols}
                    selected={selectedColumns}
                    onToggle={toggleColumn}
                  />

                  {/* EasyScholar 41 Metrics (Always accessible, expandable & searchable) */}
                  <div className="space-y-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-medium">
                          EasyScholar 期刊指标（全部 {metricCols.length} 项）
                        </span>
                        <Badge variant="secondary" className="text-[10px]">
                          已选 {selectedMetricColKeys.length}
                        </Badge>
                      </div>
                      <div className="flex items-center gap-2">
                        <div className="relative w-40">
                          <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-[var(--text-muted)]" />
                          <Input
                            value={metricSearch}
                            onChange={(e) => setMetricSearch(e.target.value)}
                            placeholder="搜索指标如 xdu/ccf…"
                            className="h-6 pl-6 text-[11px]"
                          />
                        </div>
                        <button
                          type="button"
                          onClick={() => setMetricsExpanded((v) => !v)}
                          className="inline-flex items-center gap-1 text-[11px] text-[var(--accent-primary)] hover:underline cursor-pointer"
                        >
                          {metricsExpanded
                            ? "收起"
                            : `展开全部 ${metricCols.length} 项`}
                          {metricsExpanded ? (
                            <ChevronUp className="h-3 w-3" />
                          ) : (
                            <ChevronDown className="h-3 w-3" />
                          )}
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                      {displayedMetricCols.map((opt) => (
                        <label
                          key={opt.key}
                          className="flex items-center gap-1.5 rounded px-1.5 py-1 text-[11px] hover:bg-[var(--bg-hover)]/60 cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={selectedColumns.includes(opt.key)}
                            onChange={() => toggleColumn(opt.key)}
                            className="accent-[var(--accent-primary)]"
                          />
                          <span className="truncate" title={opt.label}>
                            {opt.label}
                          </span>
                        </label>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {/* Export Submit & Result */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-3">
                <span className="text-xs text-[var(--text-muted)]">
                  预计导出{" "}
                  <strong className="font-mono-code text-[var(--text-primary)]">
                    {targetCount}
                  </strong>{" "}
                  篇文献
                </span>
                <Button
                  type="button"
                  disabled={exporting || targetCount === 0}
                  onClick={() => void handleExport()}
                >
                  {exporting ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Download className="h-4 w-4" />
                  )}
                  导出 {format.toUpperCase()} 文件
                </Button>
              </div>

              {exportResult && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--status-success)]/35 bg-[var(--status-success-bg)] px-3.5 py-2.5 text-xs">
                  <div className="flex items-center gap-2 text-[var(--status-success)]">
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                    <span className="truncate">
                      已导出 {exportResult.exportedCount} 篇文献至{" "}
                      <span className="font-mono-code">
                        {exportResult.outputPath}
                      </span>
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 text-[11px]"
                      onClick={() =>
                        void api.openLocalFile(exportResult.outputPath)
                      }
                    >
                      <ExternalLink className="h-3 w-3" />
                      打开文件
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-7 text-[11px]"
                      onClick={() =>
                        void api.revealLocalFile(exportResult.outputPath)
                      }
                    >
                      <FolderOpen className="h-3 w-3" />
                      打开目录
                    </Button>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>

          {/* Right 4 cols: Single-Project Zero-Secret Share Bundle */}
          <div className="space-y-4 lg:col-span-4">
            <Card>
              <CardHeader>
                <div className="flex items-center gap-2">
                  <PackageCheck className="h-4 w-4 text-[var(--accent-primary)]" />
                  <CardTitle>单项目分享包</CardTitle>
                </div>
                <CardDescription>
                  导出 `.scholarmind.zip` 离线项目包，可直接发送给导师或课题组成员一键合并导入。
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3.5 text-xs">
                <div className="rounded-md border border-[var(--status-success)]/30 bg-[var(--status-success-bg)]/70 p-3 text-[11px] text-[var(--status-success)]">
                  <div className="flex items-center gap-1.5 font-medium">
                    <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                    零密钥安全保证
                  </div>
                  <p className="mt-1 opacity-90">
                    分享包仅包含当前项目的文献元数据、AI 提取结果、人工修订、模板快照与期刊指标缓存，绝不包含任何 API Key。
                  </p>
                </div>

                <div className="space-y-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 p-3 text-[11px] text-[var(--text-secondary)]">
                  <div className="flex justify-between">
                    <span>项目名称</span>
                    <span className="truncate max-w-[160px] font-medium text-[var(--text-primary)]">
                      {project.name}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>包含文献</span>
                    <span className="font-mono-code">{project.paperCount} 篇</span>
                  </div>
                  <div className="flex justify-between">
                    <span>已完成分析</span>
                    <span className="font-mono-code">{project.analyzedCount} 篇</span>
                  </div>
                </div>

                <Button
                  type="button"
                  variant="secondary"
                  className="w-full"
                  disabled={exportingBundle}
                  onClick={() => void handleExportProjectBundle()}
                >
                  {exportingBundle ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <PackageCheck className="h-3.5 w-3.5" />
                  )}
                  导出 .scholarmind.zip 分享包
                </Button>
              </CardContent>
            </Card>
          </div>
        </div>
      </div>
    </div>
  );
}

function ColumnGroup({
  title,
  options,
  selected,
  onToggle,
}: {
  title: string;
  options: Array<{ key: string; label: string }>;
  selected: string[];
  onToggle: (key: string) => void;
}) {
  return (
    <div className="space-y-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 p-3">
      <div className="text-xs font-medium">{title}</div>
      <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
        {options.map((opt) => (
          <label
            key={opt.key}
            className="flex items-center gap-1.5 rounded px-1.5 py-1 text-[11px] hover:bg-[var(--bg-hover)]/60 cursor-pointer"
          >
            <input
              type="checkbox"
              checked={selected.includes(opt.key)}
              onChange={() => onToggle(opt.key)}
              className="accent-[var(--accent-primary)]"
            />
            <span className="truncate" title={opt.label}>
              {opt.label}
            </span>
          </label>
        ))}
      </div>
    </div>
  );
}
