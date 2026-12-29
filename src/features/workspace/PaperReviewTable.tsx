import * as React from "react";
import {
  type ColumnDef,
  createColumnHelper,
  tableFeatures,
  useTable,
} from "@tanstack/react-table";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ArrowDown,
  ArrowUp,
  Check,
  Columns3,
  Download,
  Filter,
  Loader2,
  Rows2,
  Rows3,
  Search,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PopoverPortal } from "@/components/ui/popover-portal";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";
import { getMetricShortLabel } from "@/lib/metrics";
import { formatSourceTypeLabel } from "@/lib/quality";
import {
  ANALYSIS_STATUS_OPTIONS,
  countActiveReviewFilters,
  getScreeningMeta,
  isEditableEventTarget,
  loadTableDensity,
  loadTableVisibleColumns,
  REVIEW_SORT_OPTIONS,
  saveTableDensity,
  saveTableVisibleColumns,
  SCREENING_STATUS_OPTIONS,
  type TableDensity,
} from "@/lib/reviewHelpers";
import { cn, extractErrorMessage } from "@/lib/utils";
import { useAppStore } from "@/stores/useAppStore";
import { useProjectStore } from "@/stores/useProjectStore";
import type {
  ReviewPaperRowDto,
  ReviewSortBy,
  ScreeningStatus,
} from "@/types/ipc";

const features = tableFeatures({});
const columnHelper = createColumnHelper<typeof features, ReviewPaperRowDto>();

function getColumnWidth(colId: string): number {
  if (colId === "select") return 38;
  if (colId === "title") return 340;
  if (colId === "journal") return 200;
  if (colId === "year") return 72;
  if (colId === "analysisStatus") return 114;
  if (colId === "screeningStatus") return 104;
  if (colId.startsWith("metric:")) return 96;
  if (colId.startsWith("ai:")) return 210;
  return 160;
}

interface PaperReviewTableProps {
  onOpenReader: (paperId: string) => void;
  onGoToExport: () => void;
  onGoToIngest: () => void;
  onDisplayedPapersChange?: (rows: ReviewPaperRowDto[]) => void;
}

interface ColumnToggleOption {
  id: string;
  label: string;
  group: "core" | "metrics" | "ai";
}

function getAnalysisStatusBadge(row: ReviewPaperRowDto): {
  label: string;
  variant: "success" | "secondary" | "danger" | "warning" | "default" | "outline";
} {
  if (row.analysisStatus === "manual_only") {
    return { label: "人工编辑", variant: "outline" };
  }
  if (
    row.analysisStatus === "reused_cache" ||
    (row.reusedFromCache && row.analysisStatus === "succeeded")
  ) {
    return { label: "复用·零耗费", variant: "success" };
  }
  if (row.analysisStatus === "succeeded") {
    return row.isEdited
      ? { label: "已分析·已修订", variant: "success" }
      : { label: "已成功", variant: "success" };
  }
  if (row.analysisStatus === "failed") {
    return { label: "失败", variant: "danger" };
  }
  if (row.analysisStatus === "unknown_billed") {
    return { label: "结果未知", variant: "warning" };
  }
  if (row.analysisStatus === "running") {
    return { label: "分析中", variant: "default" };
  }
  return { label: "待分析", variant: "secondary" };
}

export function PaperReviewTable({
  onOpenReader,
  onGoToExport,
  onGoToIngest,
  onDisplayedPapersChange,
}: PaperReviewTableProps) {
  const { settings, metricCatalog, updateSettings } = useAppStore();
  const {
    projectDetail,
    papers,
    papersLoading,
    reviewFilter,
    selectedPaperIds,
    selectedPaperId,
    setReviewFilter,
    resetReviewFilter,
    fetchPapersForActiveProject,
    togglePaperSelection,
    setSelectedPaperIds,
    clearPaperSelection,
    updateScreening,
    removePapersFromActiveProject,
  } = useProjectStore();
  const { pushToast } = useToast();

  const project = projectDetail?.project ?? null;
  const boundTemplate = projectDetail?.boundTemplate ?? null;
  const screeningEnabled = Boolean(settings.enableScreeningMode);

  // Local toolbar states
  const [keywordDraft, setKeywordDraft] = React.useState(
    reviewFilter.keyword ?? "",
  );
  const [filtersOpen, setFiltersOpen] = React.useState(false);
  const [onlyWithAbstract, setOnlyWithAbstract] = React.useState(false);
  const [onlyWithTranslation, setOnlyWithTranslation] = React.useState(false);
  const [onlyEdited, setOnlyEdited] = React.useState(false);

  // Metric filter inputs inside filter bar
  const [metricFilterKey, setMetricFilterKey] = React.useState(
    reviewFilter.metricFilters?.[0]?.key ?? "",
  );
  const [metricFilterQuery, setMetricFilterQuery] = React.useState(
    reviewFilter.metricFilters?.[0]?.query ?? "",
  );

  // Density & Column customization (persisted)
  const [density, setDensity] = React.useState<TableDensity>(() =>
    loadTableDensity(),
  );
  const [columnsPopoverOpen, setColumnsPopoverOpen] = React.useState(false);
  const columnsBtnRef = React.useRef<HTMLButtonElement | null>(null);

  // Focused row for keyboard j/k/↑/↓ navigation (independent of modal open state)
  const [focusedPaperId, setFocusedPaperId] = React.useState<string | null>(
    null,
  );

  // Build available toggleable columns based on project & boundTemplate
  const columnOptions = React.useMemo<ColumnToggleOption[]>(() => {
    const opts: ColumnToggleOption[] = [
      { id: "titleZh", label: "中文标题译文", group: "core" },
      { id: "journal", label: "期刊与分区/IF 徽章", group: "core" },
      { id: "year", label: "发表年份", group: "core" },
      { id: "analysisStatus", label: "分析状态", group: "core" },
    ];
    for (const field of boundTemplate?.fields ?? []) {
      opts.push({
        id: `ai:${field.key}`,
        label: `AI · ${field.label}`,
        group: "ai",
      });
    }
    for (const metricKey of project?.selectedMetrics ?? []) {
      opts.push({
        id: `metric:${metricKey}`,
        label: `指标 · ${getMetricShortLabel(metricKey, metricCatalog)}`,
        group: "metrics",
      });
    }
    return opts;
  }, [boundTemplate, project?.selectedMetrics, metricCatalog]);

  const defaultVisibleColumnIds = React.useMemo<string[]>(() => {
    const firstTwoAi = (boundTemplate?.fields ?? [])
      .slice(0, 2)
      .map((f) => `ai:${f.key}`);
    return ["titleZh", "journal", "year", ...firstTwoAi, "analysisStatus"];
  }, [boundTemplate]);

  const [visibleColumnIds, setVisibleColumnIds] = React.useState<string[]>(
    defaultVisibleColumnIds,
  );

  // Hydrate column preferences per project
  const projectId = project?.id ?? null;
  React.useEffect(() => {
    if (!projectId) return;
    const saved = loadTableVisibleColumns(projectId);
    if (saved && saved.length > 0) {
      setVisibleColumnIds(saved);
    } else {
      setVisibleColumnIds(defaultVisibleColumnIds);
    }
  }, [projectId, defaultVisibleColumnIds]);

  const toggleColumnVisibility = (colId: string) => {
    if (!project) return;
    setVisibleColumnIds((prev) => {
      const next = prev.includes(colId)
        ? prev.filter((id) => id !== colId)
        : [...prev, colId];
      saveTableVisibleColumns(project.id, next);
      return next;
    });
  };

  const handleToggleDensity = (next: TableDensity) => {
    setDensity(next);
    saveTableDensity(next);
  };

  const handleToggleScreeningMode = async (enabled: boolean) => {
    try {
      await updateSettings({ enableScreeningMode: enabled });
      if (!enabled && (reviewFilter.screeningStatuses?.length ?? 0) > 0) {
        setReviewFilter({ screeningStatuses: [] });
      }
    } catch (err) {
      pushToast({
        title: "切换初筛模式失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    }
  };

  // Debounce keyword search to backend
  const prevKeywordRef = React.useRef(reviewFilter.keyword ?? "");
  React.useEffect(() => {
    const timer = window.setTimeout(() => {
      if (keywordDraft !== prevKeywordRef.current) {
        prevKeywordRef.current = keywordDraft;
        setReviewFilter({ keyword: keywordDraft });
      }
    }, 220);
    return () => window.clearTimeout(timer);
  }, [keywordDraft, setReviewFilter]);

  // Refetch papers whenever reviewFilter changes
  const filterKey = JSON.stringify(reviewFilter);
  const initialMountRef = React.useRef(true);
  React.useEffect(() => {
    if (initialMountRef.current) {
      initialMountRef.current = false;
      return;
    }
    void fetchPapersForActiveProject().catch(() => {});
  }, [filterKey, fetchPapersForActiveProject]);

  // Client-side quick refinement toggles (hasAbstract / hasTranslation / isEdited)
  const displayedPapers = React.useMemo(() => {
    return papers.filter((row) => {
      if (onlyWithAbstract && !row.hasAbstract) return false;
      if (onlyWithTranslation && !(row.titleZh || row.abstractZh)) return false;
      if (onlyEdited && !row.isEdited && row.analysisStatus !== "manual_only") {
        return false;
      }
      return true;
    });
  }, [papers, onlyWithAbstract, onlyWithTranslation, onlyEdited]);

  // P2-2: Sync client-filtered paper list up to ProjectWorkspacePage -> PaperReaderModal
  React.useEffect(() => {
    onDisplayedPapersChange?.(displayedPapers);
  }, [displayedPapers, onDisplayedPapersChange]);

  // Keep focusedPaperId in sync with selectedPaperId or valid list
  React.useEffect(() => {
    if (selectedPaperId) {
      setFocusedPaperId(selectedPaperId);
    }
  }, [selectedPaperId]);

  const effectiveFocusedId = React.useMemo(() => {
    if (
      focusedPaperId &&
      displayedPapers.some((p) => p.paperId === focusedPaperId)
    ) {
      return focusedPaperId;
    }
    return displayedPapers[0]?.paperId ?? null;
  }, [focusedPaperId, displayedPapers]);

  // Scroll container & virtualizer
  const scrollParentRef = React.useRef<HTMLDivElement | null>(null);
  const rowHeight = density === "compact" ? 44 : 74;
  const rowVirtualizer = useVirtualizer({
    count: displayedPapers.length,
    getScrollElement: () => scrollParentRef.current,
    estimateSize: () => rowHeight,
    initialRect: { width: 1200, height: 600 },
    overscan: 8,
  });

  // P1-4: Re-measure virtual rows whenever density (rowHeight) changes
  React.useEffect(() => {
    rowVirtualizer.measure();
  }, [rowHeight, rowVirtualizer]);

  // Keyboard shortcuts (j/k/↑/↓, Enter to open reader, 1/2/3/0 when screeningEnabled)
  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableEventTarget(event.target)) return;
      if (displayedPapers.length === 0) return;

      const key = event.key;
      const lower = key.toLowerCase();
      const idx = displayedPapers.findIndex(
        (p) => p.paperId === effectiveFocusedId,
      );

      if (lower === "j" || key === "ArrowDown") {
        event.preventDefault();
        const nextIdx = Math.min(displayedPapers.length - 1, idx + 1);
        const target = displayedPapers[nextIdx];
        if (target) {
          setFocusedPaperId(target.paperId);
          rowVirtualizer.scrollToIndex(nextIdx, { align: "auto" });
        }
        return;
      }

      if (lower === "k" || key === "ArrowUp") {
        event.preventDefault();
        const prevIdx = Math.max(0, idx <= 0 ? 0 : idx - 1);
        const target = displayedPapers[prevIdx];
        if (target) {
          setFocusedPaperId(target.paperId);
          rowVirtualizer.scrollToIndex(prevIdx, { align: "auto" });
        }
        return;
      }

      if (key === "Enter" && effectiveFocusedId) {
        event.preventDefault();
        onOpenReader(effectiveFocusedId);
        return;
      }

      if (screeningEnabled && effectiveFocusedId) {
        const statusByKey: Record<string, ScreeningStatus> = {
          "1": "include",
          "2": "exclude",
          "3": "maybe",
          "0": "unreviewed",
        };
        const nextStatus = statusByKey[key];
        if (nextStatus) {
          event.preventDefault();
          const currentIdx = displayedPapers.findIndex(
            (p) => p.paperId === effectiveFocusedId,
          );
          void updateScreening([effectiveFocusedId], nextStatus).then(() => {
            const afterPapers = useProjectStore.getState().papers;
            if (
              !afterPapers.some((p) => p.paperId === effectiveFocusedId) &&
              afterPapers.length > 0
            ) {
              const adjIdx = Math.min(
                Math.max(0, currentIdx),
                afterPapers.length - 1,
              );
              setFocusedPaperId(afterPapers[adjIdx]?.paperId ?? null);
            }
          });
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    displayedPapers,
    effectiveFocusedId,
    onOpenReader,
    rowVirtualizer,
    screeningEnabled,
    updateScreening,
  ]);

  const selectedSet = React.useMemo(
    () => new Set(selectedPaperIds),
    [selectedPaperIds],
  );
  const allDisplayedSelected =
    displayedPapers.length > 0 &&
    displayedPapers.every((p) => selectedSet.has(p.paperId));

  const toggleSelectAll = React.useCallback(() => {
    if (allDisplayedSelected) {
      clearPaperSelection();
    } else {
      setSelectedPaperIds(displayedPapers.map((p) => p.paperId));
    }
  }, [
    allDisplayedSelected,
    clearPaperSelection,
    displayedPapers,
    setSelectedPaperIds,
  ]);

  const handleBatchScreening = async (status: ScreeningStatus) => {
    if (selectedPaperIds.length === 0) return;
    try {
      await updateScreening(selectedPaperIds, status);
      pushToast({
        title: `已将 ${selectedPaperIds.length} 篇文献标记为「${getScreeningMeta(status).label}」`,
        variant: "success",
      });
    } catch (err) {
      pushToast({
        title: "批量标记失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    }
  };

  const handleBatchRemove = async () => {
    if (selectedPaperIds.length === 0) return;
    try {
      const removed = await removePapersFromActiveProject(selectedPaperIds);
      pushToast({
        title: `已从当前项目移除 ${removed} 篇文献`,
        description: "全局文献主库与分析缓存已保留。",
        variant: "default",
      });
    } catch (err) {
      pushToast({
        title: "移除文献失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    }
  };

  const showTitleZh = visibleColumnIds.includes("titleZh");
  const showJournal = visibleColumnIds.includes("journal");
  const showYear = visibleColumnIds.includes("year");
  const showAnalysisStatus = visibleColumnIds.includes("analysisStatus");

  const visibleAiFields = React.useMemo(
    () =>
      (boundTemplate?.fields ?? []).filter((f) =>
        visibleColumnIds.includes(`ai:${f.key}`),
      ),
    [boundTemplate, visibleColumnIds],
  );

  const visibleStandaloneMetrics = React.useMemo(
    () =>
      (project?.selectedMetrics ?? []).filter((k) =>
        visibleColumnIds.includes(`metric:${k}`),
      ),
    [project?.selectedMetrics, visibleColumnIds],
  );

  // Build TanStack Table columns dynamically
  const columns = React.useMemo<
    Array<ColumnDef<typeof features, ReviewPaperRowDto, unknown>>
  >(() => {
    const cols: Array<ColumnDef<typeof features, ReviewPaperRowDto, unknown>> = [
      columnHelper.display({
        id: "select",
        header: () => (
          <input
            type="checkbox"
            aria-label="全选当前列表"
            className="h-3.5 w-3.5 accent-[var(--accent-primary)] cursor-pointer"
            checked={allDisplayedSelected}
            onChange={toggleSelectAll}
          />
        ),
        cell: ({ row }) => (
          <input
            type="checkbox"
            aria-label={`选择 ${row.original.title}`}
            className="h-3.5 w-3.5 accent-[var(--accent-primary)] cursor-pointer"
            checked={selectedSet.has(row.original.paperId)}
            onClick={(e) => e.stopPropagation()}
            onChange={() => togglePaperSelection(row.original.paperId)}
          />
        ),
      }),
      columnHelper.display({
        id: "title",
        header: () => "论文标题",
        cell: ({ row }) => {
          const item = row.original;
          const authorsSummary =
            item.authors.length > 0
              ? item.authors.slice(0, 2).join(", ") +
                (item.authors.length > 2 ? " et al." : "")
              : "";
          return (
            <div className="min-w-0 py-0.5">
              <div
                className={cn(
                  "truncate font-medium text-[var(--text-primary)]",
                  density === "compact" ? "text-xs" : "text-[13px] leading-snug",
                )}
                title={item.title}
              >
                {item.title}
              </div>
              {density === "comfortable" && (
                <div className="mt-0.5 flex items-center gap-2 text-[11px] text-[var(--text-muted)]">
                  {showTitleZh && item.titleZh ? (
                    <span
                      className="truncate text-[var(--text-secondary)]"
                      title={item.titleZh}
                    >
                      {item.titleZh}
                    </span>
                  ) : authorsSummary ? (
                    <span className="truncate">{authorsSummary}</span>
                  ) : null}
                  <span className="shrink-0 text-[10px] opacity-75">
                    {formatSourceTypeLabel(item.sourceType)}
                  </span>
                </div>
              )}
              {density === "compact" && showTitleZh && item.titleZh && (
                <div
                  className="truncate text-[10px] text-[var(--text-muted)]"
                  title={item.titleZh}
                >
                  {item.titleZh}
                </div>
              )}
            </div>
          );
        },
      }),
    ];

    if (showJournal) {
      cols.push(
        columnHelper.display({
          id: "journal",
          header: () => "期刊 & 分区 / IF",
          cell: ({ row }) => {
            const item = row.original;
            const journalName = item.journalFull || item.journalAbbr || "—";
            const badges: string[] = [];
            if (item.impactFactor !== null && item.impactFactor !== undefined) {
              badges.push(`IF ${item.impactFactor.toFixed(1)}`);
            }
            for (const key of ["sciUp", "sci", "ccf", "xdu", "pku"]) {
              const val = item.selectedMetricsValues?.[key];
              if (val && badges.length < 3) {
                badges.push(`${getMetricShortLabel(key, metricCatalog)} ${val}`);
              }
            }
            return (
              <div className="min-w-0">
                <div
                  className="truncate text-xs text-[var(--text-primary)]"
                  title={journalName}
                >
                  {journalName}
                </div>
                {badges.length > 0 && (
                  <div className="mt-0.5 flex flex-wrap gap-1">
                    {badges.map((b) => (
                      <span
                        key={b}
                        className="rounded bg-[var(--accent-soft)]/70 px-1.5 py-0 font-mono-code text-[10px] text-[var(--accent-soft-text)]"
                      >
                        {b}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            );
          },
        }),
      );
    }

    if (showYear) {
      cols.push(
        columnHelper.display({
          id: "year",
          header: () => "年份",
          cell: ({ row }) => (
            <span className="font-mono-code text-xs text-[var(--text-secondary)]">
              {row.original.publicationYear ?? "—"}
            </span>
          ),
        }),
      );
    }

    for (const metricKey of visibleStandaloneMetrics) {
      cols.push(
        columnHelper.display({
          id: `metric:${metricKey}`,
          header: () => getMetricShortLabel(metricKey, metricCatalog),
          cell: ({ row }) => (
            <span className="font-mono-code text-xs text-[var(--text-secondary)]">
              {row.original.selectedMetricsValues?.[metricKey] || "—"}
            </span>
          ),
        }),
      );
    }

    for (const field of visibleAiFields) {
      cols.push(
        columnHelper.display({
          id: `ai:${field.key}`,
          header: () => field.label,
          cell: ({ row }) => {
            const val = row.original.effectiveFields?.[field.key];
            return (
              <div
                className={cn(
                  "text-xs text-[var(--text-secondary)]",
                  density === "compact" ? "truncate" : "line-clamp-2 leading-snug",
                )}
                title={val || ""}
              >
                {val || <span className="text-[var(--text-muted)]/60">—</span>}
              </div>
            );
          },
        }),
      );
    }

    if (showAnalysisStatus) {
      cols.push(
        columnHelper.display({
          id: "analysisStatus",
          header: () => "分析状态",
          cell: ({ row }) => {
            const meta = getAnalysisStatusBadge(row.original);
            return (
              <Badge variant={meta.variant} className="text-[10px]">
                {meta.label}
              </Badge>
            );
          },
        }),
      );
    }

    if (screeningEnabled) {
      cols.push(
        columnHelper.display({
          id: "screeningStatus",
          header: () => "初筛状态",
          cell: ({ row }) => {
            const item = row.original;
            const meta = getScreeningMeta(item.screeningStatus);
            const cycleOrder: ScreeningStatus[] = [
              "include",
              "maybe",
              "exclude",
              "unreviewed",
            ];
            const nextStatus =
              cycleOrder[
                (cycleOrder.indexOf(meta.value) + 1) % cycleOrder.length
              ] ?? "unreviewed";
            return (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  void updateScreening([item.paperId], nextStatus);
                }}
                title="点击快速切换初筛状态"
                className="cursor-pointer"
              >
                <Badge variant={meta.badgeVariant} className="text-[10px]">
                  {meta.label}
                </Badge>
              </button>
            );
          },
        }),
      );
    }

    return cols;
  }, [
    allDisplayedSelected,
    density,
    metricCatalog,
    screeningEnabled,
    selectedSet,
    showAnalysisStatus,
    showJournal,
    showTitleZh,
    showYear,
    togglePaperSelection,
    toggleSelectAll,
    updateScreening,
    visibleAiFields,
    visibleStandaloneMetrics,
  ]);

  const table = useTable<typeof features, ReviewPaperRowDto>({
    features,
    data: displayedPapers,
    columns,
  });

  const rows = table.getRowModel().rows;
  // P1-5: Accumulate total minimum width across all visible columns so sticky header & virtual rows never clip during horizontal scroll
  const totalMinWidth = React.useMemo(() => {
    const headerGroup = table.getHeaderGroups()[0];
    if (!headerGroup) return 0;
    return headerGroup.headers.reduce((sum, h) => {
      const w = h.id === "title" ? 280 : getColumnWidth(h.id);
      return sum + w;
    }, 0);
  }, [table]);

  // P2-4: Expose ALL 41 EasyScholar metrics in filter select (project's selectedMetrics first)
  const orderedFilterMetrics = React.useMemo(() => {
    const selectedSet = new Set(project?.selectedMetrics ?? []);
    return [...metricCatalog].sort((a, b) => {
      const aSel = selectedSet.has(a.key) ? 0 : 1;
      const bSel = selectedSet.has(b.key) ? 0 : 1;
      return aSel - bSel;
    });
  }, [metricCatalog, project?.selectedMetrics]);
  const activeFilterCount =
    countActiveReviewFilters(reviewFilter) +
    (onlyWithAbstract ? 1 : 0) +
    (onlyWithTranslation ? 1 : 0) +
    (onlyEdited ? 1 : 0);

  const toggleScreeningPill = (status: ScreeningStatus | "all") => {
    if (status === "all") {
      setReviewFilter({ screeningStatuses: [] });
      return;
    }
    const current = reviewFilter.screeningStatuses ?? [];
    const exists = current.includes(status);
    setReviewFilter({
      screeningStatuses: exists ? [] : [status],
    });
  };

  if (!project) return null;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]">
      {/* ── Single-Row Compact Toolbar ── */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2">
        <div className="flex flex-wrap items-center gap-2">
          {/* Search Input */}
          <div className="relative w-56 sm:w-64">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
            <Input
              value={keywordDraft}
              onChange={(e) => setKeywordDraft(e.target.value)}
              placeholder="搜索标题、译文、作者、期刊、摘要…"
              className="h-8 pl-8 pr-7 text-xs"
            />
            {keywordDraft && (
              <button
                type="button"
                onClick={() => {
                  setKeywordDraft("");
                  prevKeywordRef.current = "";
                  setReviewFilter({ keyword: "" });
                }}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                aria-label="清空搜索"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {/* Multi-dim Filter Toggle */}
          <Button
            type="button"
            variant={filtersOpen || activeFilterCount > 0 ? "soft" : "outline"}
            size="sm"
            className="h-8 text-xs"
            onClick={() => setFiltersOpen((v) => !v)}
          >
            <Filter className="h-3.5 w-3.5" />
            多维筛选
            {activeFilterCount > 0 && (
              <Badge variant="default" className="ml-0.5 px-1.5 py-0 text-[10px]">
                {activeFilterCount}
              </Badge>
            )}
          </Button>

          {/* Sort Select + Direction */}
          <div className="flex items-center gap-1">
            <Select
              value={reviewFilter.sortBy ?? "imported_at"}
              onValueChange={(v) =>
                setReviewFilter({ sortBy: v as ReviewSortBy })
              }
            >
              <SelectTrigger className="h-8 w-32 text-xs">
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
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="h-8 w-8"
              onClick={() =>
                setReviewFilter({
                  sortDir: reviewFilter.sortDir === "asc" ? "desc" : "asc",
                })
              }
              aria-label="切换排序方向"
              title={reviewFilter.sortDir === "asc" ? "当前升序" : "当前降序"}
            >
              {reviewFilter.sortDir === "asc" ? (
                <ArrowUp className="h-3.5 w-3.5" />
              ) : (
                <ArrowDown className="h-3.5 w-3.5" />
              )}
            </Button>
          </div>
        </div>

        {/* Right Controls: Density + Columns + Optional Screening Toggle + Export */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Density Toggle */}
          <div
            className="inline-flex rounded-md border border-[var(--border-default)] bg-[var(--bg-subtle)]/50 p-0.5"
            role="group"
            aria-label="表格密度"
          >
            <button
              type="button"
              onClick={() => handleToggleDensity("comfortable")}
              className={cn(
                "inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer",
                density === "comfortable"
                  ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-2xs"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]",
              )}
              title="舒适双行密度"
            >
              <Rows2 className="h-3 w-3" />
              舒适
            </button>
            <button
              type="button"
              onClick={() => handleToggleDensity("compact")}
              className={cn(
                "inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer",
                density === "compact"
                  ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-2xs"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]",
              )}
              title="紧凑单行密度"
            >
              <Rows3 className="h-3 w-3" />
              紧凑
            </button>
          </div>

          {/* Column Picker Button */}
          <Button
            ref={columnsBtnRef}
            type="button"
            variant="outline"
            size="sm"
            className="h-8 text-xs"
            onClick={() => setColumnsPopoverOpen((v) => !v)}
          >
            <Columns3 className="h-3.5 w-3.5" />
            列设置
          </Button>

          {/* Optional Screening Mode Toggle (OFF by default) */}
          <label className="flex items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-subtle)]/40 px-2.5 py-1 text-[11px] text-[var(--text-secondary)] cursor-pointer">
            <span>初筛模式</span>
            <Switch
              checked={screeningEnabled}
              onCheckedChange={(v) => void handleToggleScreeningMode(v)}
              aria-label="切换初筛模式"
            />
          </label>

          {/* Quick Export */}
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 text-xs"
            onClick={onGoToExport}
          >
            <Download className="h-3.5 w-3.5" />
            导出
          </Button>
        </div>
      </div>

      {/* ── Collapsible Multi-Dimensional Filter Panel ── */}
      {filtersOpen && (
        <div className="shrink-0 space-y-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 px-4 py-3 text-xs">
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
            <div>
              <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                分析状态
              </label>
              <Select
                value={reviewFilter.analysisStatuses?.[0] ?? "all"}
                onValueChange={(v) =>
                  setReviewFilter({
                    analysisStatuses: v === "all" ? [] : [v],
                  })
                }
              >
                <SelectTrigger className="h-7 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部状态</SelectItem>
                  {ANALYSIS_STATUS_OPTIONS.map((o) => (
                    <SelectItem key={o.value} value={o.value}>
                      {o.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div>
              <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                发表年份范围
              </label>
              <div className="flex items-center gap-1">
                <Input
                  type="number"
                  placeholder="起"
                  className="h-7 font-mono-code text-xs"
                  value={reviewFilter.yearMin ?? ""}
                  onChange={(e) =>
                    setReviewFilter({
                      yearMin: e.target.value ? Number(e.target.value) : null,
                    })
                  }
                />
                <span className="text-[var(--text-muted)]">–</span>
                <Input
                  type="number"
                  placeholder="止"
                  className="h-7 font-mono-code text-xs"
                  value={reviewFilter.yearMax ?? ""}
                  onChange={(e) =>
                    setReviewFilter({
                      yearMax: e.target.value ? Number(e.target.value) : null,
                    })
                  }
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                最低影响因子 (IF ≥)
              </label>
              <Input
                type="number"
                step="0.5"
                min="0"
                placeholder="如 5.0"
                className="h-7 font-mono-code text-xs"
                value={reviewFilter.minImpactFactor ?? ""}
                onChange={(e) =>
                  setReviewFilter({
                    minImpactFactor: e.target.value
                      ? Number(e.target.value)
                      : null,
                  })
                }
              />
            </div>

            <div>
              <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                EasyScholar 指标筛选
              </label>
              <div className="flex items-center gap-1">
                <Select
                  value={metricFilterKey || "__none__"}
                  onValueChange={(v) => {
                    const nextKey = v === "__none__" ? "" : v;
                    setMetricFilterKey(nextKey);
                    setReviewFilter({
                      metricFilters:
                        nextKey && metricFilterQuery.trim()
                          ? [{ key: nextKey, query: metricFilterQuery.trim() }]
                          : [],
                    });
                  }}
                >
                  <SelectTrigger className="h-7 w-28 text-[11px]">
                    <SelectValue placeholder="指标" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none__">不限</SelectItem>
                    {orderedFilterMetrics.map((m) => (
                      <SelectItem key={m.key} value={m.key}>
                        {getMetricShortLabel(m.key, metricCatalog)} ({m.label})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Input
                  placeholder="如 Q1 / 1区"
                  className="h-7 text-xs"
                  value={metricFilterQuery}
                  onChange={(e) => {
                    const q = e.target.value;
                    setMetricFilterQuery(q);
                    setReviewFilter({
                      metricFilters:
                        metricFilterKey && q.trim()
                          ? [{ key: metricFilterKey, query: q.trim() }]
                          : [],
                    });
                  }}
                />
              </div>
            </div>

            <div className="flex flex-col justify-end">
              <div className="flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={onlyWithAbstract}
                    onChange={(e) => setOnlyWithAbstract(e.target.checked)}
                    className="accent-[var(--accent-primary)]"
                  />
                  <span>有摘要</span>
                </label>
                <label className="flex items-center gap-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={onlyWithTranslation}
                    onChange={(e) => setOnlyWithTranslation(e.target.checked)}
                    className="accent-[var(--accent-primary)]"
                  />
                  <span>有译文</span>
                </label>
                <label className="flex items-center gap-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={onlyEdited}
                    onChange={(e) => setOnlyEdited(e.target.checked)}
                    className="accent-[var(--accent-primary)]"
                  />
                  <span>已修订</span>
                </label>
                {activeFilterCount > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setKeywordDraft("");
                      prevKeywordRef.current = "";
                      setMetricFilterKey("");
                      setMetricFilterQuery("");
                      setOnlyWithAbstract(false);
                      setOnlyWithTranslation(false);
                      setOnlyEdited(false);
                      resetReviewFilter();
                    }}
                    className="ml-auto text-[11px] text-[var(--accent-primary)] hover:underline cursor-pointer"
                  >
                    重置筛选
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── Optional Screening Pills Bar (ONLY shown when screeningEnabled === true) ── */}
      {screeningEnabled && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)]/30 px-4 py-1.5 text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            <ScreeningPill
              active={(reviewFilter.screeningStatuses?.length ?? 0) === 0}
              label="全部"
              count={project.paperCount}
              onClick={() => toggleScreeningPill("all")}
            />
            <ScreeningPill
              active={
                reviewFilter.screeningStatuses?.includes("unreviewed") ?? false
              }
              label="未筛 (0)"
              count={project.unreviewedCount}
              onClick={() => toggleScreeningPill("unreviewed")}
            />
            <ScreeningPill
              active={
                reviewFilter.screeningStatuses?.includes("include") ?? false
              }
              label="纳入 (1)"
              count={project.includeCount}
              onClick={() => toggleScreeningPill("include")}
            />
            <ScreeningPill
              active={
                reviewFilter.screeningStatuses?.includes("maybe") ?? false
              }
              label="待定 (3)"
              count={project.maybeCount}
              onClick={() => toggleScreeningPill("maybe")}
            />
            <ScreeningPill
              active={
                reviewFilter.screeningStatuses?.includes("exclude") ?? false
              }
              label="排除 (2)"
              count={project.excludeCount}
              onClick={() => toggleScreeningPill("exclude")}
            />
          </div>
          <span className="hidden text-[11px] text-[var(--text-muted)] md:inline">
            快捷键：j/k 上下行 · Enter 打开详情 · 1 纳入 · 2 排除 · 3 待定 · 0 重置
          </span>
        </div>
      )}

      {/* ── Bulk Selection Bar (when rows checked) ── */}
      {selectedPaperIds.length > 0 && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--accent-primary)]/30 bg-[var(--accent-soft)]/50 px-4 py-1.5 text-xs">
          <div className="flex items-center gap-2">
            <span className="font-medium text-[var(--accent-soft-text)]">
              已勾选 {selectedPaperIds.length} 篇文献
            </span>
            <button
              type="button"
              onClick={clearPaperSelection}
              className="text-[11px] text-[var(--text-muted)] hover:underline cursor-pointer"
            >
              取消勾选
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {screeningEnabled &&
              SCREENING_STATUS_OPTIONS.map((opt) => (
                <Button
                  key={opt.value}
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 text-[11px]"
                  onClick={() => void handleBatchScreening(opt.value)}
                >
                  标记为{opt.label}
                </Button>
              ))}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 text-[11px]"
              onClick={onGoToExport}
            >
              <Download className="h-3 w-3" />
              导出所选
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 text-[11px] text-[var(--status-danger)]"
              onClick={() => void handleBatchRemove()}
            >
              <Trash2 className="h-3 w-3" />
              移出项目
            </Button>
          </div>
        </div>
      )}

      {/* ── Main Full-Width Virtualized Table Canvas (Single Scroll Container) ── */}
      <div
        ref={scrollParentRef}
        className="relative min-h-0 flex-1 overflow-auto"
      >
        {papersLoading && displayedPapers.length === 0 ? (
          <div className="flex h-full items-center justify-center gap-2 text-xs text-[var(--text-muted)]">
            <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-primary)]" />
            正在加载项目文献…
          </div>
        ) : displayedPapers.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center">
            <Sparkles className="h-7 w-7 text-[var(--text-muted)]/60" />
            <p className="text-sm font-medium">
              {project.paperCount === 0
                ? "当前项目还没有文献"
                : "没有符合当前筛选条件的文献"}
            </p>
            <p className="max-w-sm text-xs text-[var(--text-muted)]">
              {project.paperCount === 0
                ? "前往「步骤 1 · 文献采集」从 PubMed 下载或导入本地文献文件。"
                : "尝试清空搜索词或重置多维筛选条件。"}
            </p>
            {project.paperCount === 0 ? (
              <Button
                type="button"
                size="sm"
                className="mt-1"
                onClick={onGoToIngest}
              >
                前往文献采集
              </Button>
            ) : (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="mt-1"
                onClick={() => {
                  setKeywordDraft("");
                  prevKeywordRef.current = "";
                  setMetricFilterKey("");
                  setMetricFilterQuery("");
                  setOnlyWithAbstract(false);
                  setOnlyWithTranslation(false);
                  setOnlyEdited(false);
                  resetReviewFilter();
                }}
              >
                清空所有筛选
              </Button>
            )}
          </div>
        ) : (
          <div
            className="min-w-full"
            style={
              totalMinWidth > 0 ? { minWidth: `${totalMinWidth}px` } : undefined
            }
          >
            {/* Sticky Header Row */}
            <div className="sticky top-0 z-10 flex border-b border-[var(--border-default)] bg-[var(--bg-subtle)] text-[11px] font-semibold text-[var(--text-muted)]">
              {table.getHeaderGroups().map((headerGroup) =>
                headerGroup.headers.map((header) => {
                  const isTitle = header.id === "title";
                  const colW = getColumnWidth(header.id);
                  return (
                    <div
                      key={header.id}
                      style={{
                        width: isTitle ? undefined : colW,
                        minWidth: isTitle ? 280 : colW,
                        flex: isTitle ? "1 1 320px" : "0 0 auto",
                      }}
                      className="flex items-center px-3 py-2"
                    >
                      {header.isPlaceholder ? null : (
                        <table.FlexRender header={header} />
                      )}
                    </div>
                  );
                }),
              )}
            </div>

            {/* Virtualized Rows */}
            <div
              style={{
                height: `${rowVirtualizer.getTotalSize()}px`,
                position: "relative",
                width: "100%",
              }}
            >
              {rowVirtualizer.getVirtualItems().map((virtualRow) => {
                const row = rows[virtualRow.index];
                if (!row) return null;
                const item = row.original;
                const isFocused = item.paperId === effectiveFocusedId;
                const isChecked = selectedSet.has(item.paperId);

                return (
                  <div
                    key={row.id}
                    data-paper-id={item.paperId}
                    onClick={() => {
                      setFocusedPaperId(item.paperId);
                      onOpenReader(item.paperId);
                    }}
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      width: "100%",
                      height: `${virtualRow.size}px`,
                      transform: `translateY(${virtualRow.start}px)`,
                    }}
                    className={cn(
                      "flex items-center border-b border-[var(--border-subtle)] transition-colors cursor-pointer",
                      isChecked
                        ? "bg-[var(--accent-soft)]/35"
                        : isFocused
                          ? "bg-[var(--bg-hover)]/75"
                          : "hover:bg-[var(--bg-hover)]/50",
                    )}
                  >
                    {row.getAllCells().map((cell) => {
                      const isTitle = cell.column.id === "title";
                      const colW = getColumnWidth(cell.column.id);
                      return (
                        <div
                          key={cell.id}
                          style={{
                            width: isTitle ? undefined : colW,
                            minWidth: isTitle ? 280 : colW,
                            flex: isTitle ? "1 1 320px" : "0 0 auto",
                          }}
                          className="overflow-hidden px-3"
                        >
                          <table.FlexRender cell={cell} />
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Footer Status Bar */}
      <div className="flex shrink-0 items-center justify-between border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-1.5 text-[11px] text-[var(--text-muted)]">
        <span>
          显示 <strong className="font-mono-code">{displayedPapers.length}</strong>{" "}
          / {project.paperCount} 篇文献 · 点击任意行打开双栏详情大弹窗
        </span>
        <span className="hidden sm:inline">
          模板：{boundTemplate ? `${boundTemplate.name} (v${boundTemplate.version})` : "未绑定"}
        </span>
      </div>

      {/* Column Visibility Popover (Portal) */}
      <PopoverPortal
        open={columnsPopoverOpen}
        onOpenChange={setColumnsPopoverOpen}
        anchorRef={columnsBtnRef}
        align="end"
        side="bottom"
        role="dialog"
        className="w-64 p-3"
      >
        <div className="space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold">自定义显示列</span>
            <button
              type="button"
              onClick={() => {
                setVisibleColumnIds(defaultVisibleColumnIds);
                saveTableVisibleColumns(project.id, defaultVisibleColumnIds);
              }}
              className="text-[11px] text-[var(--accent-primary)] hover:underline cursor-pointer"
            >
              恢复默认
            </button>
          </div>
          <div className="max-h-72 space-y-1 overflow-y-auto pr-1">
            {columnOptions.map((opt) => {
              const checked = visibleColumnIds.includes(opt.id);
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => toggleColumnVisibility(opt.id)}
                  className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-xs hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  <span className="truncate">{opt.label}</span>
                  <span
                    className={cn(
                      "flex h-4 w-4 shrink-0 items-center justify-center rounded border",
                      checked
                        ? "border-[var(--accent-primary)] bg-[var(--accent-primary)] text-white"
                        : "border-[var(--border-strong)]",
                    )}
                  >
                    {checked && <Check className="h-3 w-3" />}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </PopoverPortal>
    </div>
  );
}

function ScreeningPill({
  active,
  label,
  count,
  onClick,
}: {
  active: boolean;
  label: string;
  count: number;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors cursor-pointer",
        active
          ? "border-[var(--accent-primary)] bg-[var(--accent-soft)] text-[var(--accent-soft-text)]"
          : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]",
      )}
    >
      <span>{label}</span>
      <span className="font-mono-code text-[10px] opacity-80">{count}</span>
    </button>
  );
}
