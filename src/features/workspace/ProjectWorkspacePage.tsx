import * as React from "react";
import {
  Activity,
  Copy,
  Download,
  FileUp,
  FolderPlus,
  Loader2,
  MoreHorizontal,
  PackageCheck,
  Pause,
  Pencil,
  Play,
  Sparkles,
  Table2,
  Trash2,
  X,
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
import { PopoverPortal } from "@/components/ui/popover-portal";
import { useToast } from "@/components/ui/toast";
import { PaperReaderModal } from "@/features/workspace/PaperReaderModal";
import { PaperReviewTable } from "@/features/workspace/PaperReviewTable";
import { ProjectAnalyzeStep } from "@/features/workspace/ProjectAnalyzeStep";
import { ProjectExportStep } from "@/features/workspace/ProjectExportStep";
import { ProjectIngestStep } from "@/features/workspace/ProjectIngestStep";
import {
  buildQualityMetricRows,
  formatSourceTypeLabel,
  getQualityGrade,
} from "@/lib/quality";
import { sanitizeFileName } from "@/lib/reviewHelpers";
import { api } from "@/lib/tauri";
import { cn, extractErrorMessage } from "@/lib/utils";
import { useAppStore } from "@/stores/useAppStore";
import { type ProjectStep, useProjectStore } from "@/stores/useProjectStore";
import type { ReviewPaperRowDto } from "@/types/ipc";

const STEPS: Array<{
  id: ProjectStep;
  num: number;
  label: string;
  shortLabel: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: "ingest", num: 1, label: "文献采集", shortLabel: "采集", icon: FileUp },
  {
    id: "analyze",
    num: 2,
    label: "分析配置与进度",
    shortLabel: "分析",
    icon: Sparkles,
  },
  { id: "review", num: 3, label: "论文表格", shortLabel: "表格", icon: Table2 },
  { id: "export", num: 4, label: "导出与分享", shortLabel: "导出", icon: Download },
];

export function ProjectWorkspacePage() {
  const { setActiveSection, loadDashboardSummary } = useAppStore();
  const {
    projectDetail,
    activeProjectStep,
    batchSnapshot,
    activeDownloads,
    setProjectStep,
    selectPaper,
    updateProject,
    cloneProjectConfig,
    deleteProject,
  } = useProjectStore();
  const { pushToast } = useToast();

  const project = projectDetail?.project ?? null;
  const quality = projectDetail?.quality ?? null;

  // PaperReaderModal open state + synced displayed papers list (P2-2)
  const [readerOpen, setReaderOpen] = React.useState(false);
  const [displayedPapers, setDisplayedPapers] = React.useState<
    ReviewPaperRowDto[] | undefined
  >(undefined);

  // Compact Step-3 batch progress strip dismissal (re-opens on new run)
  const [stripDismissedForStatus, setStripDismissedForStatus] =
    React.useState<string | null>(null);

  // Quality capsule popover & Project ... menu popover
  const [qualityOpen, setQualityOpen] = React.useState(false);
  const qualityBtnRef = React.useRef<HTMLButtonElement | null>(null);
  const [menuOpen, setMenuOpen] = React.useState(false);
  const menuBtnRef = React.useRef<HTMLButtonElement | null>(null);

  const [renameOpen, setRenameOpen] = React.useState(false);
  const [renameDraft, setRenameDraft] = React.useState("");
  const [deleteOpen, setDeleteOpen] = React.useState(false);

  React.useEffect(() => {
    if (batchSnapshot?.status === "running") {
      setStripDismissedForStatus(null);
    }
  }, [batchSnapshot?.status]);

  if (!project || !quality) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
        <FolderPlus className="h-9 w-9 text-[var(--text-muted)]/60" />
        <h2 className="text-sm font-semibold">暂未选中文献项目</h2>
        <p className="max-w-sm text-xs text-[var(--text-muted)]">
          从左侧项目列表选择一个项目，或返回首页工作台创建新的 PubMed / 本地导入项目。
        </p>
        <Button
          type="button"
          size="sm"
          onClick={() => setActiveSection("dashboard")}
        >
          返回首页工作台
        </Button>
      </div>
    );
  }

  const grade = getQualityGrade(quality.overallCompleteness);
  const qualityRows = buildQualityMetricRows(quality);
  const qualitySources = Object.entries(quality.sourceBreakdown);

  const isRunning = batchSnapshot?.status === "running";
  const isPaused = batchSnapshot?.status === "paused";
  const isDownloading = Boolean(activeDownloads[project.id]);

  const queueTotal =
    batchSnapshot?.runQueueTotal ?? batchSnapshot?.analysisTotal ?? 0;
  const queueDone =
    batchSnapshot?.runQueueDone ?? batchSnapshot?.analysisDone ?? 0;
  const showCompactStrip =
    activeProjectStep === "review" &&
    batchSnapshot !== null &&
    (isRunning ||
      isPaused ||
      (batchSnapshot.status === "completed" &&
        stripDismissedForStatus !== "completed"));

  const handleOpenReader = (paperId: string) => {
    void selectPaper(paperId);
    setReaderOpen(true);
  };

  const handleRenameSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renameDraft.trim()) return;
    try {
      await updateProject(project.id, { name: renameDraft.trim() });
      setRenameOpen(false);
      void loadDashboardSummary().catch(() => {});
      pushToast({ title: "项目名称已更新", variant: "success" });
    } catch (err) {
      pushToast({
        title: "重命名失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    }
  };

  const handleClone = async () => {
    setMenuOpen(false);
    try {
      const cloned = await cloneProjectConfig(project.id);
      void loadDashboardSummary().catch(() => {});
      pushToast({
        title: `已克隆配置为：${cloned.name}`,
        variant: "success",
      });
    } catch (err) {
      pushToast({
        title: "克隆失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    }
  };

  const handleExportBundle = async () => {
    setMenuOpen(false);
    try {
      const dest = await api.chooseBackupSavePath(sanitizeFileName(project.name));
      if (!dest) return;
      const res = await api.exportProjectBundle(project.id, dest);
      pushToast({
        title: "已导出单项目分享包",
        description: `包含 ${res.counts.papers} 篇文献与 ${res.counts.analysisResults} 条分析结果`,
        variant: "success",
      });
    } catch (err) {
      pushToast({
        title: "导出失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    }
  };

  const handleDelete = async () => {
    try {
      await deleteProject(project.id);
      setDeleteOpen(false);
      void loadDashboardSummary().catch(() => {});
      setActiveSection("dashboard");
      pushToast({ title: `已删除项目：${project.name}`, variant: "default" });
    } catch (err) {
      pushToast({
        title: "删除失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">
      {/* ── Single-Row Compact Project Topbar (~52px, no wrap) ── */}
      <header className="flex h-13 shrink-0 items-center justify-between gap-3 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-4">
        {/* Left: Project Name + Paper Count + Quality Capsule */}
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setRenameDraft(project.name);
              setRenameOpen(true);
            }}
            className="truncate max-w-[200px] text-sm font-semibold tracking-tight hover:text-[var(--accent-primary)] cursor-pointer"
            title={`${project.name}（点击重命名）`}
          >
            {project.name}
          </button>

          <Badge variant="secondary" className="shrink-0 font-mono-code text-[10px]">
            {project.paperCount} 篇
          </Badge>

          <button
            ref={qualityBtnRef}
            type="button"
            onClick={() => setQualityOpen((v) => !v)}
            className={cn(
              "hidden shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors lg:inline-flex cursor-pointer",
              grade.variant === "success"
                ? "border-[var(--status-success)]/35 bg-[var(--status-success-bg)] text-[var(--status-success)]"
                : "border-[var(--border-default)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]",
            )}
            title="点击查看 5 维文献数据完整度体检"
          >
            <Activity className="h-3 w-3" />
            <span>完整度 {quality.overallCompleteness.toFixed(0)}%</span>
          </button>
        </div>

        {/* Center: 4-Step Flow Stepper (P2-1: fits cleanly at 920px minimum window width) */}
        <nav
          aria-label="项目四步流程"
          className="flex shrink-0 items-center gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)]/50 p-0.5"
        >
          {STEPS.map((step) => {
            const Icon = step.icon;
            const active = activeProjectStep === step.id;
            const showDot =
              (step.id === "ingest" && isDownloading) ||
              (step.id === "analyze" && (isRunning || isPaused));

            return (
              <button
                key={step.id}
                type="button"
                onClick={() => setProjectStep(step.id)}
                className={cn(
                  "relative inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium transition-colors cursor-pointer xl:px-2.5",
                  active
                    ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-2xs ring-1 ring-[var(--border-default)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]",
                )}
              >
                <Icon
                  className={cn(
                    "h-3.5 w-3.5 shrink-0",
                    active
                      ? "text-[var(--accent-primary)]"
                      : "text-[var(--text-muted)]",
                  )}
                />
                <span className="hidden xl:inline">
                  {step.num}. {step.label}
                </span>
                <span className="hidden md:inline xl:hidden">
                  {step.num}. {step.shortLabel}
                </span>
                <span className="md:hidden">{step.num}</span>
                {showDot && (
                  <span
                    className={cn(
                      "h-1.5 w-1.5 rounded-full",
                      isPaused
                        ? "bg-[var(--status-warning)]"
                        : "bg-[var(--accent-primary)] animate-pulse",
                    )}
                  />
                )}
              </button>
            );
          })}
        </nav>

        {/* Right: Quick Status Pill + Project Menu */}
        <div className="flex shrink-0 items-center gap-1.5">
          {isRunning && activeProjectStep !== "analyze" && (
            <Button
              type="button"
              variant="soft"
              size="sm"
              className="hidden h-7 text-[11px] xl:inline-flex"
              onClick={() => setProjectStep("analyze")}
            >
              <Loader2 className="h-3 w-3 animate-spin" />
              分析中 {queueDone}/{queueTotal}
            </Button>
          )}
          {isPaused && activeProjectStep !== "analyze" && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="hidden h-7 border-[var(--status-warning)]/40 text-[11px] text-[var(--status-warning)] xl:inline-flex"
              onClick={() => setProjectStep("analyze")}
            >
              已暂停 · 去继续
            </Button>
          )}
          <Button
            ref={menuBtnRef}
            type="button"
            variant="ghost"
            size="icon"
            className="h-8 w-8"
            onClick={() => setMenuOpen((v) => !v)}
            aria-label="项目操作菜单"
          >
            <MoreHorizontal className="h-4 w-4" />
          </Button>
        </div>
      </header>

      {/* ── Single-Line Compact Live Batch Progress Strip on Step 3 (~40px) ── */}
      {showCompactStrip && batchSnapshot && (
        <div className="flex h-10 shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--accent-soft)]/35 px-4 text-xs">
          <div className="flex min-w-0 items-center gap-2">
            {isRunning && (
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent-primary)]" />
            )}
            <span className="truncate font-medium">
              {isRunning
                ? batchSnapshot.activeStage === "metrics"
                  ? `阶段一期刊指标：${batchSnapshot.metricsDone}/${batchSnapshot.metricsTotal}`
                  : `阶段二 AI 分析：${queueDone}/${queueTotal}`
                : isPaused
                  ? `批量分析已暂停（已完成 ${batchSnapshot.projectSucceededTotal ?? project.analyzedCount}/${project.paperCount}）`
                  : `本轮批量分析已完成（成功 ${batchSnapshot.succeededCount} · 复用 ${batchSnapshot.cachedCount}${batchSnapshot.failedCount > 0 ? ` · 失败 ${batchSnapshot.failedCount}` : ""}）`}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {isRunning && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-6 px-2 text-[11px]"
                onClick={async () => {
                  try {
                    await api.pauseBatchAnalysis(project.id);
                  } catch (err) {
                    pushToast({
                      title: "暂停批量分析失败",
                      description: extractErrorMessage(err),
                      variant: "error",
                    });
                  }
                }}
              >
                <Pause className="h-3 w-3" />
                暂停
              </Button>
            )}
            {isPaused && (
              <Button
                type="button"
                size="sm"
                className="h-6 px-2 text-[11px]"
                onClick={async () => {
                  try {
                    await api.resumeBatchAnalysis(project.id);
                    pushToast({ title: "已恢复批量 AI 分析", variant: "success" });
                  } catch (err) {
                    pushToast({
                      title: "恢复批量分析失败",
                      description: extractErrorMessage(err),
                      variant: "error",
                    });
                  }
                }}
              >
                <Play className="h-3 w-3" />
                继续
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-[11px]"
              onClick={() => setProjectStep("analyze")}
            >
              查看详情
            </Button>
            {batchSnapshot.status === "completed" && (
              <button
                type="button"
                onClick={() => setStripDismissedForStatus("completed")}
                className="rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                aria-label="收起完成提示"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
      )}

      {/* ── Active Step Content ── */}
      {activeProjectStep === "ingest" && <ProjectIngestStep />}
      {activeProjectStep === "analyze" && <ProjectAnalyzeStep />}
      {activeProjectStep === "review" && (
        <PaperReviewTable
          onOpenReader={handleOpenReader}
          onGoToExport={() => setProjectStep("export")}
          onGoToIngest={() => setProjectStep("ingest")}
          onDisplayedPapersChange={setDisplayedPapers}
        />
      )}
      {activeProjectStep === "export" && <ProjectExportStep />}

      {/* ── Centered 88vw×86vh Two-Column Paper Detail Modal ── */}
      <PaperReaderModal
        open={readerOpen}
        onOpenChange={setReaderOpen}
        displayedPapers={displayedPapers}
      />

      {/* ── Quality Audit Capsule Popover (Portal) ── */}
      <PopoverPortal
        open={qualityOpen}
        onOpenChange={setQualityOpen}
        anchorRef={qualityBtnRef}
        align="start"
        side="bottom"
        role="dialog"
        className="w-80 p-3.5"
      >
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold">文献数据质量体检</span>
            <Badge variant={grade.variant} className="text-[10px]">
              {quality.overallCompleteness.toFixed(0)}% · {grade.label}
            </Badge>
          </div>
          <div className="space-y-2">
            {qualityRows.map((row) => (
              <div key={row.key} className="space-y-1 text-[11px]">
                <div className="flex items-center justify-between">
                  <span className="text-[var(--text-secondary)]">
                    {row.label}
                  </span>
                  <span className="font-mono-code text-[var(--text-muted)]">
                    {row.covered}/{quality.totalPapers} ({row.rate.toFixed(0)}%)
                  </span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--border-default)]">
                  <div
                    className={cn(
                      "h-full rounded-full",
                      row.rate >= 90
                        ? "bg-[var(--status-success)]"
                        : row.rate >= 60
                          ? "bg-[var(--accent-primary)]"
                          : "bg-[var(--status-warning)]",
                    )}
                    style={{ width: `${Math.min(100, Math.max(0, row.rate))}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
          {qualitySources.length > 0 && (
            <div className="flex flex-wrap gap-1 border-t border-[var(--border-subtle)] pt-2">
              {qualitySources.map(([src, count]) => (
                <Badge key={src} variant="outline" className="text-[10px]">
                  {formatSourceTypeLabel(src)}: {count}
                </Badge>
              ))}
              {quality.reusedCacheCount > 0 && (
                <Badge variant="success" className="text-[10px]">
                  复用缓存: {quality.reusedCacheCount}
                </Badge>
              )}
            </div>
          )}
        </div>
      </PopoverPortal>

      {/* ── Project Actions Menu Popover (Portal) ── */}
      <PopoverPortal
        open={menuOpen}
        onOpenChange={setMenuOpen}
        anchorRef={menuBtnRef}
        align="end"
        side="bottom"
        className="w-40 p-1"
      >
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            setMenuOpen(false);
            setRenameDraft(project.name);
            setRenameOpen(true);
          }}
          className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-xs hover:bg-[var(--bg-hover)] cursor-pointer"
        >
          <Pencil className="h-3.5 w-3.5" />
          重命名项目
        </button>
        <button
          type="button"
          role="menuitem"
          onClick={() => void handleClone()}
          className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-xs hover:bg-[var(--bg-hover)] cursor-pointer"
        >
          <Copy className="h-3.5 w-3.5" />
          克隆项目配置
        </button>
        <button
          type="button"
          role="menuitem"
          onClick={() => void handleExportBundle()}
          className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-xs hover:bg-[var(--bg-hover)] cursor-pointer"
        >
          <PackageCheck className="h-3.5 w-3.5" />
          导出项目包
        </button>
        <div className="my-1 border-t border-[var(--border-subtle)]" />
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            setMenuOpen(false);
            setDeleteOpen(true);
          }}
          className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-xs text-[var(--status-danger)] hover:bg-[var(--status-danger-bg)] cursor-pointer"
        >
          <Trash2 className="h-3.5 w-3.5" />
          删除项目
        </button>
      </PopoverPortal>

      {/* Rename Dialog */}
      <Dialog open={renameOpen} onOpenChange={setRenameOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>重命名项目</DialogTitle>
          </DialogHeader>
          <form
            onSubmit={(e) => void handleRenameSubmit(e)}
            className="space-y-3"
          >
            <Input
              value={renameDraft}
              onChange={(e) => setRenameDraft(e.target.value)}
              autoFocus
              required
            />
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setRenameOpen(false)}
              >
                取消
              </Button>
              <Button type="submit">保存</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Delete Confirm Dialog */}
      <Dialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>确认删除项目「{project.name}」？</DialogTitle>
            <DialogDescription>
              此操作将软删除该项目及其文献关联，但全局文献主库（papers）与历史 AI 分析缓存将完整保留。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteOpen(false)}>
              取消
            </Button>
            <Button variant="destructive" onClick={() => void handleDelete()}>
              确认删除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
