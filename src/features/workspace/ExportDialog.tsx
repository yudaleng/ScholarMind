import * as React from "react";
import {
  CheckCircle2,
  Download,
  FileCode2,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Loader2,
  Quote,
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
import { useToast } from "@/components/ui/toast";
import {
  buildExportColumnOptions,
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
    desc: "含 DOI 蓝色超链接、41 项期刊指标、人工修订优先与超长字段续表",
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
}: ExportDialogProps) {
  const { pushToast } = useToast();
  const [format, setFormat] = React.useState<ExportFormat>("xlsx");
  const [scope, setScope] = React.useState<ExportScope>("filtered");
  const [exporting, setExporting] = React.useState(false);
  const [lastResult, setLastResult] = React.useState<ExportResultDto | null>(
    null,
  );

  const columnOptions = React.useMemo(
    () =>
      buildExportColumnOptions(
        project.selectedMetrics,
        metricCatalog,
        boundTemplate,
      ),
    [boundTemplate, metricCatalog, project.selectedMetrics],
  );

  const [checkedCols, setCheckedCols] = React.useState<Set<string>>(() =>
    new Set(columnOptions.map((c) => c.key)),
  );

  React.useEffect(() => {
    if (open) {
      setLastResult(null);
      if (initialScope) {
        setScope(initialScope);
      } else if (selectedPaperIds.length > 0) {
        setScope("selected");
      } else if (filteredCount !== project.paperCount) {
        setScope("filtered");
      } else {
        setScope("all");
      }
      setCheckedCols(new Set(columnOptions.map((c) => c.key)));
    }
  }, [
    columnOptions,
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

  const toggleCol = (key: string) => {
    setCheckedCols((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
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

  const groupedColumns: Array<{
    group: "base" | "screening" | "metrics" | "ai";
    title: string;
  }> = [
    { group: "base", title: "基础题录" },
    { group: "screening", title: "人工初筛" },
    { group: "metrics", title: "EasyScholar 期刊指标" },
    { group: "ai", title: "AI 分析与人工修订字段" },
  ];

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
                    onClick={() =>
                      setCheckedCols(
                        new Set(
                          columnOptions
                            .filter((c) => c.group === "base" || c.group === "screening")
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

              <div className="space-y-2.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)]/30 p-3">
                {groupedColumns.map(({ group, title }) => {
                  const items = columnOptions.filter((c) => c.group === group);
                  if (items.length === 0) return null;
                  return (
                    <div key={group} className="space-y-1.5">
                      <div className="text-[11px] font-medium text-[var(--text-muted)]">
                        {title}
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {items.map((col) => {
                          const checked = checkedCols.has(col.key);
                          return (
                            <label
                              key={col.key}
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
                                onChange={() => toggleCol(col.key)}
                                className="h-3 w-3 accent-[var(--accent-primary)]"
                              />
                              <span>{col.label}</span>
                            </label>
                          );
                        })}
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
