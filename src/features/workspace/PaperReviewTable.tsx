import * as React from "react";
import {
  createColumnHelper,
  tableFeatures,
  useTable,
} from "@tanstack/react-table";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Check,
  Download,
  FileText,
  Filter,
  HelpCircle,
  Loader2,
  Pencil,
  RotateCcw,
  Search,
  Sparkles,
  StickyNote,
  Trash2,
  X,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { getMetricShortLabel } from "@/lib/metrics";
import { formatSourceTypeLabel } from "@/lib/quality";
import {
  ANALYSIS_STATUS_OPTIONS,
  countActiveReviewFilters,
  getScreeningMeta,
  isEditableEventTarget,
  REVIEW_SORT_OPTIONS,
  SCREENING_STATUS_OPTIONS,
} from "@/lib/reviewHelpers";
import { cn } from "@/lib/utils";
import type {
  MetricDefinition,
  ProjectPaperFilter,
  ProjectSummaryDto,
  ReviewPaperRowDto,
  ReviewSortBy,
  ScreeningStatus,
} from "@/types/ipc";

interface PaperReviewTableProps {
  project: ProjectSummaryDto;
  sourceKeys: string[];
  papers: ReviewPaperRowDto[];
  loading: boolean;
  filter: ProjectPaperFilter;
  selectedPaperId: string | null;
  selectedPaperIds: string[];
  metricCatalog: MetricDefinition[];
  onFilterChange: (patch: Partial<ProjectPaperFilter>) => void;
  onResetFilter: () => void;
  onSelectPaper: (paperId: string) => void;
  onToggleSelect: (paperId: string) => void;
  onSelectAllFiltered: (paperIds: string[]) => void;
  onClearSelection: () => void;
  onBulkScreening: (paperIds: string[], status: ScreeningStatus) => void;
  onBulkRemove: (paperIds: string[]) => void;
  onExportSelected: () => void;
  onGoToSearch: () => void;
}

const reviewTableFeatures = tableFeatures({});
const columnHelper = createColumnHelper<
  typeof reviewTableFeatures,
  ReviewPaperRowDto
>();

export function PaperReviewTable({
  project,
  sourceKeys,
  papers,
  loading,
  filter,
  selectedPaperId,
  selectedPaperIds,
  metricCatalog,
  onFilterChange,
  onResetFilter,
  onSelectPaper,
  onToggleSelect,
  onSelectAllFiltered,
  onClearSelection,
  onBulkScreening,
  onBulkRemove,
  onExportSelected,
  onGoToSearch,
}: PaperReviewTableProps) {
  const scrollContainerRef = React.useRef<HTMLDivElement | null>(null);
  const [showAdvanced, setShowAdvanced] = React.useState(false);

  const selectedSet = React.useMemo(
    () => new Set(selectedPaperIds),
    [selectedPaperIds],
  );

  const activeFilterCount = countActiveReviewFilters(filter);
  const allFilteredSelected =
    papers.length > 0 && papers.every((p) => selectedSet.has(p.paperId));

  const activeMetricFilter = filter.metricFilters?.[0] ?? {
    key: "",
    query: "",
  };

  const previewMetricKeys = React.useMemo(
    () =>
      project.selectedMetrics.length > 0
        ? project.selectedMetrics.slice(0, 4)
        : ["sciif", "sciUp", "ccf", "xdu"],
    [project.selectedMetrics],
  );

  // Keyboard shortcuts: j/k or ArrowUp/ArrowDown to move, 1/2/3/0 to screen
  const papersRef = React.useRef(papers);
  papersRef.current = papers;
  const selectedPaperIdRef = React.useRef(selectedPaperId);
  selectedPaperIdRef.current = selectedPaperId;

  const rowVirtualizer = useVirtualizer({
    count: papers.length,
    getScrollElement: () => scrollContainerRef.current,
    estimateSize: () => 102,
    overscan: 10,
  });

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableEventTarget(event.target)) return;

      const list = papersRef.current;
      if (list.length === 0) return;

      const currentId = selectedPaperIdRef.current;
      const currentIdx = currentId
        ? list.findIndex((p) => p.paperId === currentId)
        : -1;

      if (event.key === "ArrowDown" || event.key === "j") {
        event.preventDefault();
        const nextIdx =
          currentIdx < 0 ? 0 : Math.min(list.length - 1, currentIdx + 1);
        const nextPaper = list[nextIdx];
        if (nextPaper) {
          onSelectPaper(nextPaper.paperId);
          rowVirtualizer.scrollToIndex(nextIdx, { align: "auto" });
        }
        return;
      }

      if (event.key === "ArrowUp" || event.key === "k") {
        event.preventDefault();
        const prevIdx =
          currentIdx <= 0 ? 0 : Math.max(0, currentIdx - 1);
        const prevPaper = list[prevIdx];
        if (prevPaper) {
          onSelectPaper(prevPaper.paperId);
          rowVirtualizer.scrollToIndex(prevIdx, { align: "auto" });
        }
        return;
      }

      if (!currentId) return;

      const shortcutMap: Record<string, ScreeningStatus> = {
        "1": "include",
        "2": "exclude",
        "3": "maybe",
        "0": "unreviewed",
      };
      const targetStatus = shortcutMap[event.key];
      if (targetStatus) {
        event.preventDefault();
        onBulkScreening([currentId], targetStatus);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onBulkScreening, onSelectPaper, rowVirtualizer]);

  const toggleScreeningPill = (status: ScreeningStatus | "all") => {
    if (status === "all") {
      onFilterChange({ screeningStatuses: [] });
      return;
    }
    const curr = filter.screeningStatuses ?? [];
    const exists = curr.includes(status);
    onFilterChange({
      screeningStatuses: exists
        ? curr.filter((s) => s !== status)
        : [...curr, status],
    });
  };

  const columns = React.useMemo(
    () =>
      columnHelper.columns([
        columnHelper.display({
          id: "select",
          header: () => (
            <input
              type="checkbox"
              checked={allFilteredSelected}
              onChange={(e) => {
                if (e.target.checked) {
                  onSelectAllFiltered(papers.map((p) => p.paperId));
                } else {
                  onClearSelection();
                }
              }}
              aria-label="全选当前筛选文献"
              className="h-3.5 w-3.5 rounded border-[var(--border-default)] accent-[var(--accent-primary)] cursor-pointer"
            />
          ),
          cell: ({ row }) => {
            const checked = selectedSet.has(row.original.paperId);
            return (
              <input
                type="checkbox"
                checked={checked}
                onClick={(e) => e.stopPropagation()}
                onChange={() => onToggleSelect(row.original.paperId)}
                aria-label={`勾选 ${row.original.title}`}
                className="h-3.5 w-3.5 rounded border-[var(--border-default)] accent-[var(--accent-primary)] cursor-pointer"
              />
            );
          },
        }),
        columnHelper.accessor("title", {
          header: "文献题录与核心期刊指标",
          cell: ({ row }) => {
            const paper = row.original;
            const journal = paper.journalFull ?? paper.journalAbbr;
            const metricBadges = previewMetricKeys
              .map((k) => ({ key: k, val: paper.selectedMetricsValues[k] }))
              .filter((x): x is { key: string; val: string } => Boolean(x.val));

            return (
              <div className="min-w-0">
                <div className="line-clamp-1 text-[13px] font-medium leading-snug text-[var(--text-primary)]">
                  {paper.title}
                </div>
                {paper.titleZh && (
                  <div className="mt-0.5 line-clamp-1 text-[11.5px] leading-snug text-[var(--text-secondary)]">
                    {paper.titleZh}
                  </div>
                )}
                <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[var(--text-muted)]">
                  {paper.publicationYear && (
                    <span className="font-mono-code font-medium text-[var(--text-secondary)]">
                      {paper.publicationYear}
                    </span>
                  )}
                  {journal && (
                    <span className="max-w-[210px] truncate">{journal}</span>
                  )}
                  {paper.authors.length > 0 && (
                    <span className="max-w-[180px] truncate">
                      {paper.authors.slice(0, 2).join(", ")}
                      {paper.authors.length > 2 ? " et al." : ""}
                    </span>
                  )}
                  {paper.screeningNote && (
                    <span
                      className="inline-flex items-center gap-0.5 text-[var(--accent-primary)]"
                      title={paper.screeningNote}
                    >
                      <StickyNote className="h-3 w-3" />
                      备注
                    </span>
                  )}
                </div>
                {metricBadges.length > 0 && (
                  <div className="mt-1 flex flex-wrap gap-1">
                    {metricBadges.map((mb) => (
                      <Badge
                        key={mb.key}
                        variant="secondary"
                        className="px-1.5 py-0 text-[10px]"
                      >
                        {getMetricShortLabel(mb.key, metricCatalog)} {mb.val}
                      </Badge>
                    ))}
                  </div>
                )}
              </div>
            );
          },
        }),
        columnHelper.accessor("screeningStatus", {
          header: "初筛",
          cell: ({ row }) => {
            const meta = getScreeningMeta(row.original.screeningStatus);
            return (
              <Badge variant={meta.badgeVariant} className="text-[10px]">
                {meta.label}
              </Badge>
            );
          },
        }),
        columnHelper.accessor("analysisStatus", {
          header: "状态与来源",
          cell: ({ row }) => {
            const paper = row.original;
            return (
              <div className="flex flex-col items-end gap-1">
                <div className="flex items-center gap-1">
                  <Badge variant="outline" className="text-[10px]">
                    {formatSourceTypeLabel(paper.sourceType)}
                  </Badge>
                  {!paper.hasAbstract && (
                    <Badge variant="warning" className="text-[10px]">
                      无摘要
                    </Badge>
                  )}
                </div>
                <div className="flex items-center gap-1">
                  <AnalysisBadge
                    status={paper.analysisStatus}
                    reusedFromCache={paper.reusedFromCache}
                  />
                  {paper.isEdited && (
                    <span
                      title="已人工修订字段"
                      className="inline-flex h-4 w-4 items-center justify-center rounded bg-[var(--accent-soft)] text-[var(--accent-primary)]"
                    >
                      <Pencil className="h-2.5 w-2.5" />
                    </span>
                  )}
                </div>
              </div>
            );
          },
        }),
      ]),
    [
      allFilteredSelected,
      metricCatalog,
      onClearSelection,
      onSelectAllFiltered,
      onToggleSelect,
      papers,
      previewMetricKeys,
      selectedSet,
    ],
  );

  const table = useTable({
    features: reviewTableFeatures,
    data: papers,
    columns,
    getRowId: (row) => row.paperId,
  });

  const rows = table.getRowModel().rows;
  const virtualItems = rowVirtualizer.getVirtualItems();

  const screeningCounts: Record<ScreeningStatus, number> = {
    include: project.includeCount,
    exclude: project.excludeCount,
    maybe: project.maybeCount,
    unreviewed: project.unreviewedCount,
  };

  return (
    <div className="relative flex min-h-[420px] flex-col overflow-hidden rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)]">
      {/* Row 1: Search, Screening Pills, Sort & Advanced Toggle */}
      <div className="space-y-2 border-b border-[var(--border-subtle)] px-3.5 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[200px] flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
            <Input
              value={filter.keyword ?? ""}
              onChange={(e) => onFilterChange({ keyword: e.target.value })}
              placeholder="搜索标题/译文、作者、期刊、摘要、DOI、PMID、备注或提取结果…"
              className="h-8 pl-8 text-xs"
            />
          </div>

          <div className="flex items-center gap-1">
            <div className="w-32">
              <Select
                value={filter.sortBy ?? "imported_at"}
                onValueChange={(val) =>
                  onFilterChange({ sortBy: val as ReviewSortBy })
                }
              >
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {REVIEW_SORT_OPTIONS.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value}>
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="h-8 w-8"
              title={
                (filter.sortDir ?? "desc") === "desc"
                  ? "当前降序（点击切换升序）"
                  : "当前升序（点击切换降序）"
              }
              onClick={() =>
                onFilterChange({
                  sortDir: (filter.sortDir ?? "desc") === "desc" ? "asc" : "desc",
                })
              }
            >
              {(filter.sortDir ?? "desc") === "desc" ? (
                <ArrowDown className="h-3.5 w-3.5" />
              ) : (
                <ArrowUp className="h-3.5 w-3.5" />
              )}
            </Button>
          </div>

          <Button
            type="button"
            variant={showAdvanced || activeFilterCount > 0 ? "secondary" : "outline"}
            size="sm"
            className="h-8 text-xs"
            onClick={() => setShowAdvanced((v) => !v)}
          >
            <Filter className="h-3.5 w-3.5" />
            多维筛选
            {activeFilterCount > 0 && (
              <Badge variant="default" className="ml-0.5 px-1.5 py-0 text-[10px]">
                {activeFilterCount}
              </Badge>
            )}
          </Button>

          {activeFilterCount > 0 && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-8 text-xs text-[var(--text-muted)]"
              onClick={onResetFilter}
            >
              <RotateCcw className="h-3 w-3" />
              重置
            </Button>
          )}
        </div>

        {/* Screening Quick Filter Pills */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => toggleScreeningPill("all")}
              className={cn(
                "rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors cursor-pointer",
                (filter.screeningStatuses?.length ?? 0) === 0
                  ? "border-[var(--accent-primary)] bg-[var(--accent-soft)] text-[var(--accent-primary)]"
                  : "border-[var(--border-default)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]",
              )}
            >
              全部 ({project.paperCount})
            </button>
            {SCREENING_STATUS_OPTIONS.map((opt) => {
              const active = (filter.screeningStatuses ?? []).includes(opt.value);
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => toggleScreeningPill(opt.value)}
                  className={cn(
                    "rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors cursor-pointer",
                    active
                      ? "border-[var(--accent-primary)] bg-[var(--accent-soft)] text-[var(--accent-primary)]"
                      : "border-[var(--border-default)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]",
                  )}
                >
                  {opt.label} ({screeningCounts[opt.value]})
                </button>
              );
            })}
          </div>
          <span className="text-[11px] text-[var(--text-muted)]">
            当前显示 {papers.length} / {project.paperCount} 篇
          </span>
        </div>

        {/* Collapsible Advanced Multi-Dim Filters */}
        {showAdvanced && (
          <div className="grid grid-cols-1 gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 p-2.5 sm:grid-cols-2 xl:grid-cols-4">
            {/* Analysis Status */}
            <div className="space-y-1">
              <label className="text-[10px] font-medium text-[var(--text-muted)]">
                AI 分析状态
              </label>
              <Select
                value={filter.analysisStatuses?.[0] ?? "all"}
                onValueChange={(val) =>
                  onFilterChange({
                    analysisStatuses: val === "all" ? [] : [val],
                  })
                }
              >
                <SelectTrigger className="h-7 text-xs">
                  <SelectValue placeholder="全部状态" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部状态</SelectItem>
                  {ANALYSIS_STATUS_OPTIONS.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value}>
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* Source Type */}
            <div className="space-y-1">
              <label className="text-[10px] font-medium text-[var(--text-muted)]">
                文献来源
              </label>
              <Select
                value={filter.sourceTypes?.[0] ?? "all"}
                onValueChange={(val) =>
                  onFilterChange({
                    sourceTypes: val === "all" ? [] : [val],
                  })
                }
              >
                <SelectTrigger className="h-7 text-xs">
                  <SelectValue placeholder="全部来源" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部来源</SelectItem>
                  {sourceKeys.map((src) => (
                    <SelectItem key={src} value={src}>
                      {formatSourceTypeLabel(src)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* Year Range + Min IF */}
            <div className="space-y-1">
              <label className="text-[10px] font-medium text-[var(--text-muted)]">
                年份区间 & 最低 IF
              </label>
              <div className="flex items-center gap-1">
                <Input
                  type="number"
                  placeholder="起年"
                  value={filter.yearMin ?? ""}
                  onChange={(e) =>
                    onFilterChange({
                      yearMin: e.target.value ? Number(e.target.value) : null,
                    })
                  }
                  className="h-7 px-2 text-xs"
                />
                <span className="text-[10px] text-[var(--text-muted)]">-</span>
                <Input
                  type="number"
                  placeholder="止年"
                  value={filter.yearMax ?? ""}
                  onChange={(e) =>
                    onFilterChange({
                      yearMax: e.target.value ? Number(e.target.value) : null,
                    })
                  }
                  className="h-7 px-2 text-xs"
                />
                <Input
                  type="number"
                  step="0.5"
                  placeholder="IF≥"
                  value={filter.minImpactFactor ?? ""}
                  onChange={(e) =>
                    onFilterChange({
                      minImpactFactor: e.target.value
                        ? Number(e.target.value)
                        : null,
                    })
                  }
                  className="h-7 w-16 px-2 text-xs"
                />
              </div>
            </div>

            {/* EasyScholar Metric Filter */}
            <div className="space-y-1">
              <label className="text-[10px] font-medium text-[var(--text-muted)]">
                EasyScholar 指标匹配（含 19 所高校）
              </label>
              <div className="flex items-center gap-1">
                <Select
                  value={activeMetricFilter.key || "none"}
                  onValueChange={(val) => {
                    if (val === "none") {
                      onFilterChange({ metricFilters: [] });
                    } else {
                      onFilterChange({
                        metricFilters: [
                          { key: val, query: activeMetricFilter.query },
                        ],
                      });
                    }
                  }}
                >
                  <SelectTrigger className="h-7 w-28 text-xs">
                    <SelectValue placeholder="选指标" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">不限指标</SelectItem>
                    {metricCatalog.map((m) => (
                      <SelectItem key={m.key} value={m.key}>
                        {m.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Input
                  placeholder="如 1区 / A / A类"
                  disabled={!activeMetricFilter.key}
                  value={activeMetricFilter.query}
                  onChange={(e) =>
                    onFilterChange({
                      metricFilters: activeMetricFilter.key
                        ? [
                            {
                              key: activeMetricFilter.key,
                              query: e.target.value,
                            },
                          ]
                        : [],
                    })
                  }
                  className="h-7 flex-1 px-2 text-xs"
                />
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Table Header */}
      <div className="grid grid-cols-[36px_minmax(0,1fr)_76px_138px] items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 px-3.5 py-2 text-[11px] font-medium text-[var(--text-muted)]">
        {table.getHeaderGroups()[0]?.headers.map((header, idx) => (
          <div
            key={header.id}
            className={cn(
              idx === 2 && "text-center",
              idx === 3 && "text-right",
            )}
          >
            {header.isPlaceholder ? null : <table.FlexRender header={header} />}
          </div>
        ))}
      </div>

      {/* Virtualized Body */}
      <div
        ref={scrollContainerRef}
        className="flex-1 overflow-y-auto"
      >
        {loading ? (
          <div className="flex items-center justify-center py-12 text-xs text-[var(--text-muted)]">
            <Loader2 className="mr-2 h-4 w-4 animate-spin text-[var(--accent-primary)]" />
            正在加载项目文献…
          </div>
        ) : rows.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
            <FileText className="h-8 w-8 text-[var(--text-muted)]" />
            <h3 className="mt-3 text-sm font-semibold">
              {project.paperCount === 0
                ? "该项目尚未纳入文献"
                : "没有符合当前筛选条件的文献"}
            </h3>
            <p className="mt-1 max-w-md text-xs text-[var(--text-muted)]">
              {project.paperCount === 0
                ? "前往「检索与导入」通过 PubMed 在线分片下载，或拖入 Web of Science / PubMed / ScienceDirect / RIS / BibTeX 文件。"
                : "尝试清空关键词或点击右上角「重置」恢复全部文献。"}
            </p>
            {project.paperCount === 0 && (
              <Button size="sm" className="mt-4" onClick={onGoToSearch}>
                前往检索与导入
                <ArrowRight className="h-3.5 w-3.5" />
              </Button>
            )}
          </div>
        ) : (
          <div
            style={{
              height: `${rowVirtualizer.getTotalSize()}px`,
              position: "relative",
              width: "100%",
            }}
          >
            {virtualItems.map((virtualRow) => {
              const row = rows[virtualRow.index];
              if (!row) return null;
              const paper = row.original;
              const isSelected = paper.paperId === selectedPaperId;
              const isChecked = selectedSet.has(paper.paperId);

              return (
                <div
                  key={row.id}
                  data-index={virtualRow.index}
                  ref={rowVirtualizer.measureElement}
                  role="row"
                  tabIndex={0}
                  onClick={() => onSelectPaper(paper.paperId)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onSelectPaper(paper.paperId);
                    }
                  }}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    transform: `translateY(${virtualRow.start}px)`,
                  }}
                  className={cn(
                    "grid grid-cols-[36px_minmax(0,1fr)_76px_138px] items-center gap-2 border-b border-[var(--border-subtle)] px-3.5 py-2.5 text-left transition-colors cursor-pointer outline-none",
                    isSelected
                      ? "bg-[var(--accent-soft)]/70"
                      : isChecked
                        ? "bg-[var(--bg-subtle)]/70"
                        : "hover:bg-[var(--bg-hover)]/50",
                  )}
                >
                  {row.getAllCells().map((cell, idx) => (
                    <div
                      key={cell.id}
                      className={cn(
                        idx === 2 && "flex justify-center",
                        idx === 3 && "flex justify-end",
                      )}
                    >
                      <table.FlexRender cell={cell} />
                    </div>
                  ))}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Floating Bulk Action Bar */}
      {selectedPaperIds.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--accent-primary)]/30 bg-[var(--accent-soft)]/90 px-3.5 py-2 backdrop-blur-sm">
          <div className="flex items-center gap-2 text-xs font-medium text-[var(--accent-primary)]">
            <span>已勾选 {selectedPaperIds.length} 篇文献</span>
            <button
              type="button"
              onClick={onClearSelection}
              className="rounded px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-surface)]/70 cursor-pointer"
            >
              取消选择
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className="h-7 text-[11px]"
              onClick={() => onBulkScreening(selectedPaperIds, "include")}
            >
              <Check className="h-3 w-3 text-[var(--status-success)]" />
              标为纳入
            </Button>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className="h-7 text-[11px]"
              onClick={() => onBulkScreening(selectedPaperIds, "exclude")}
            >
              <X className="h-3 w-3 text-[var(--status-danger)]" />
              标为排除
            </Button>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className="h-7 text-[11px]"
              onClick={() => onBulkScreening(selectedPaperIds, "maybe")}
            >
              <HelpCircle className="h-3 w-3 text-[var(--status-warning)]" />
              标为待定
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 text-[11px]"
              onClick={() => onBulkScreening(selectedPaperIds, "unreviewed")}
            >
              重置未筛
            </Button>
            <Button
              type="button"
              size="sm"
              variant="default"
              className="h-7 text-[11px]"
              onClick={onExportSelected}
            >
              <Download className="h-3 w-3" />
              导出勾选
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 text-[11px] text-[var(--status-danger)] hover:text-[var(--status-danger)]"
              onClick={() => onBulkRemove(selectedPaperIds)}
            >
              <Trash2 className="h-3 w-3" />
              移出
            </Button>
          </div>
        </div>
      )}

      {/* Subtle Keyboard Shortcuts Legend */}
      <div className="flex items-center justify-between border-t border-[var(--border-subtle)] bg-[var(--bg-subtle)]/30 px-3.5 py-1.5 text-[10px] text-[var(--text-muted)]">
        <span>
          快捷键：<kbd className="font-mono-code">↑/↓</kbd> 或{" "}
          <kbd className="font-mono-code">j/k</kbd> 切换 ·{" "}
          <kbd className="font-mono-code">1</kbd> 纳入 ·{" "}
          <kbd className="font-mono-code">2</kbd> 排除 ·{" "}
          <kbd className="font-mono-code">3</kbd> 待定 ·{" "}
          <kbd className="font-mono-code">0</kbd> 未筛
        </span>
        <span>虚拟滚动已启用</span>
      </div>
    </div>
  );
}

function AnalysisBadge({
  status,
  reusedFromCache,
}: {
  status: string;
  reusedFromCache: boolean;
}) {
  if (status === "reused_cache" || (status === "succeeded" && reusedFromCache)) {
    return (
      <Badge variant="success" className="text-[10px]">
        <Sparkles className="h-2.5 w-2.5" />
        缓存复用
      </Badge>
    );
  }
  if (status === "succeeded") {
    return (
      <Badge variant="success" className="text-[10px]">
        已分析
      </Badge>
    );
  }
  if (status === "unknown_billed") {
    return (
      <Badge variant="warning" className="text-[10px]">
        结果未知
      </Badge>
    );
  }
  if (status === "failed") {
    return (
      <Badge variant="danger" className="text-[10px]">
        分析失败
      </Badge>
    );
  }
  if (status === "running") {
    return (
      <Badge variant="default" className="text-[10px]">
        <Loader2 className="h-2.5 w-2.5 animate-spin" />
        运行中
      </Badge>
    );
  }
  return (
    <Badge variant="secondary" className="text-[10px]">
      待分析
    </Badge>
  );
}
