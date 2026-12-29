import * as React from "react";
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Database,
  Download,
  FileUp,
  FolderKanban,
  Loader2,
  Pause,
  Play,
  Plus,
  Search,
  Sparkles,
  Square,
  Wand2,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/components/ui/toast";
import { formatPauseReason } from "@/lib/metrics";
import { formatCostByCurrency } from "@/lib/reviewHelpers";
import { api } from "@/lib/tauri";
import { cn, extractErrorMessage } from "@/lib/utils";
import { useAppStore } from "@/stores/useAppStore";
import { useProjectStore } from "@/stores/useProjectStore";
import type {
  BatchProgressSnapshot,
  ProjectSummaryDto,
  PubMedDownloadProgressEvent,
} from "@/types/ipc";

function formatShortDate(ts: number): string {
  if (!ts) return "";
  const ms = ts > 1_000_000_000_000 ? ts : ts * 1000;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function sourceModeLabel(mode: string): string {
  if (mode === "pubmed_online") return "PubMed 检索";
  if (mode === "local_import") return "本地导入";
  return "混合来源";
}

export function DashboardPage() {
  const {
    providers,
    templates,
    settings,
    dashboardSummary,
    dashboardLoading,
    loadDashboardSummary,
    setActiveSection,
    openSettingsTab,
    setOnboardingOpen,
  } = useAppStore();
  const {
    projects,
    activeDownloads,
    batchSnapshotsByProject,
    createProject,
    selectProject,
    loadActiveDownloads,
    clearDownloadProgress,
  } = useProjectStore();
  const { pushToast } = useToast();

  const [quickCreateMode, setQuickCreateMode] = React.useState<
    "pubmed" | "local" | null
  >(null);
  const [quickName, setQuickName] = React.useState("");
  const [creating, setCreating] = React.useState(false);
  const [taskBusyId, setTaskBusyId] = React.useState<string | null>(null);

  React.useEffect(() => {
    void loadDashboardSummary().catch(() => {});
    void loadActiveDownloads().catch(() => {});
  }, [loadDashboardSummary, loadActiveDownloads]);

  // Determine whether AI model config is missing or bound to a disabled provider
  const batchProvider = providers.find(
    (p) => p.id === settings.batchAnalysisSlot?.providerId,
  );
  const needsAiSetup =
    providers.length === 0 ||
    !settings.batchAnalysisSlot?.providerId ||
    !settings.batchAnalysisSlot?.modelId ||
    !batchProvider ||
    !batchProvider.isEnabled;

  // Merge live Zustand activeDownloads with dashboard snapshot
  const mergedDownloads = React.useMemo<PubMedDownloadProgressEvent[]>(() => {
    const map = new Map<string, PubMedDownloadProgressEvent>();
    for (const d of dashboardSummary?.activeDownloads ?? []) {
      map.set(d.projectId, d);
    }
    for (const d of Object.values(activeDownloads)) {
      map.set(d.projectId, d);
    }
    return Array.from(map.values());
  }, [dashboardSummary?.activeDownloads, activeDownloads]);

  // Merge live Zustand batch snapshots with dashboard activeBatches
  const mergedBatches = React.useMemo<BatchProgressSnapshot[]>(() => {
    const map = new Map<string, BatchProgressSnapshot>();
    for (const b of dashboardSummary?.activeBatches ?? []) {
      map.set(b.projectId, b);
    }
    for (const b of Object.values(batchSnapshotsByProject)) {
      if (b.status === "running" || b.status === "paused") {
        map.set(b.projectId, b);
      } else {
        map.delete(b.projectId);
      }
    }
    return Array.from(map.values());
  }, [dashboardSummary?.activeBatches, batchSnapshotsByProject]);

  const recentProjects: ProjectSummaryDto[] =
    dashboardSummary?.recentProjects ?? projects;

  const projectNameMap = React.useMemo(() => {
    const map = new Map<string, string>();
    for (const p of recentProjects) map.set(p.id, p.name);
    for (const p of projects) map.set(p.id, p.name);
    return map;
  }, [recentProjects, projects]);

  const openQuickCreate = (mode: "pubmed" | "local") => {
    const today = new Date().toISOString().slice(0, 10);
    setQuickName(
      mode === "pubmed" ? `PubMed 检索 ${today}` : `本地文献导入 ${today}`,
    );
    setQuickCreateMode(mode);
  };

  const handleQuickCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickCreateMode || !quickName.trim()) return;
    setCreating(true);
    try {
      const created = await createProject(
        {
          name: quickName.trim(),
          description: "",
          sourceMode:
            quickCreateMode === "pubmed" ? "pubmed_online" : "local_import",
          templateId: templates[0]?.id,
          downloadLimit: settings.defaultDownloadLimit || 20,
        },
        { step: "ingest", ingestTab: quickCreateMode },
      );
      setQuickCreateMode(null);
      setActiveSection("project");
      void loadDashboardSummary().catch(() => {});
      pushToast({ title: `已创建项目：${created.name}`, variant: "success" });
    } catch (err) {
      pushToast({
        title: "创建项目失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    } finally {
      setCreating(false);
    }
  };

  const handleCancelDownload = async (projectId: string) => {
    setTaskBusyId(projectId);
    try {
      await api.cancelPubMedDownload(projectId);
      clearDownloadProgress(projectId);
      void loadDashboardSummary().catch(() => {});
      pushToast({ title: "已请求取消 PubMed 下载", variant: "default" });
    } catch (err) {
      pushToast({
        title: "取消下载失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    } finally {
      setTaskBusyId(null);
    }
  };

  const handlePauseBatch = async (projectId: string) => {
    setTaskBusyId(projectId);
    try {
      await api.pauseBatchAnalysis(projectId);
      void loadDashboardSummary().catch(() => {});
    } catch (err) {
      pushToast({
        title: "暂停失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    } finally {
      setTaskBusyId(null);
    }
  };

  const handleResumeBatch = async (projectId: string) => {
    setTaskBusyId(projectId);
    try {
      await api.resumeBatchAnalysis(projectId);
      void loadDashboardSummary().catch(() => {});
      pushToast({ title: "已恢复批量 AI 分析", variant: "success" });
    } catch (err) {
      pushToast({
        title: "恢复批量分析失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    } finally {
      setTaskBusyId(null);
    }
  };

  const handleEnterProject = (
    projectId: string,
    step?: "ingest" | "analyze" | "review" | "export",
    ingestTab?: "pubmed" | "local",
  ) => {
    setActiveSection("project");
    void selectProject(projectId, step ? { step, ingestTab } : undefined);
  };

  const hasActiveTasks =
    mergedDownloads.length > 0 || mergedBatches.length > 0;

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      {/* Conditional Single-Line Amber Setup Reminder (Auto-hidden once configured) */}
      {needsAiSetup && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--status-warning)]/35 bg-[var(--status-warning-bg)] px-4 py-2.5 text-xs"
        >
          <div className="flex items-center gap-2 text-[var(--status-warning)]">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span className="font-medium">
              {providers.length === 0
                ? "尚未配置 AI 分析模型，完成配置后即可启用检索式生成与批量结构化提取。"
                : "批量分析模型槽位未配置或对应接入商已停用，请先选定可用模型。"}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              className="h-7 text-xs"
              onClick={() => openSettingsTab("models")}
            >
              立即配置
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 text-xs"
              onClick={() => setOnboardingOpen(true)}
            >
              <Wand2 className="h-3 w-3" />
              配置向导
            </Button>
          </div>
        </div>
      )}

      {/* Top Row: Title + Quick Actions */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">首页工作台</h1>
          <p className="mt-1 text-xs text-[var(--text-muted)]">
            全局科研文献库概览、活动任务监控与项目快速入口
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            onClick={() => openQuickCreate("pubmed")}
          >
            <Plus className="h-3.5 w-3.5" />
            新建 PubMed 检索
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => openQuickCreate("local")}
          >
            <FileUp className="h-3.5 w-3.5" />
            导入本地文献
          </Button>
        </div>
      </div>

      {/* 3 Compact Global Library Stat Cards */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <StatCard
          icon={<BookOpen className="h-4 w-4 text-[var(--accent-primary)]" />}
          label="累计去重文献数"
          value={dashboardSummary?.totalUniquePapers ?? 0}
          unit="篇"
          hint="全局 papers 主库跨项目唯一文献"
          loading={dashboardLoading && !dashboardSummary}
        />
        <StatCard
          icon={<Database className="h-4 w-4 text-[var(--accent-primary)]" />}
          label="已缓存期刊数"
          value={dashboardSummary?.totalCachedJournals ?? 0}
          unit="种"
          hint="EasyScholar 41 项指标本地长效缓存"
          loading={dashboardLoading && !dashboardSummary}
        />
        <StatCard
          icon={<Sparkles className="h-4 w-4 text-[var(--status-success)]" />}
          label="复用省下分析次数"
          value={dashboardSummary?.totalCacheReusedAnalyses ?? 0}
          unit="次"
          hint="跨项目同模板零耗费直接复用"
          loading={dashboardLoading && !dashboardSummary}
        />
      </div>

      {/* Active & Paused Tasks Section */}
      {hasActiveTasks && (
        <section className="space-y-2.5">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              正在进行与待续跑任务
            </h2>
            <span className="text-[11px] text-[var(--text-muted)]">
              {mergedDownloads.length + mergedBatches.length} 项活动任务
            </span>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {/* Active PubMed Downloads */}
            {mergedDownloads.map((dl) => {
              const pct =
                dl.target > 0
                  ? Math.min(100, Math.round((dl.fetched / dl.target) * 100))
                  : 0;
              const projName =
                projectNameMap.get(dl.projectId) ?? "PubMed 检索项目";
              return (
                <Card
                  key={`dl-${dl.projectId}`}
                  className="border-[var(--accent-primary)]/30"
                >
                  <CardContent className="space-y-2.5 p-4">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <Download className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />
                          <span className="truncate text-xs font-semibold">
                            {projName}
                          </span>
                          <Badge variant="default" className="text-[10px]">
                            PubMed 下载中
                          </Badge>
                        </div>
                        <p className="mt-1 truncate text-[11px] text-[var(--text-muted)]">
                          {dl.message || "正在从 NCBI 拉取文献元数据…"}
                        </p>
                      </div>
                      <span className="font-mono-code shrink-0 text-xs font-semibold">
                        {dl.fetched} / {dl.target || "—"}
                      </span>
                    </div>

                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                      <div
                        className="h-full rounded-full bg-[var(--accent-primary)] transition-[width] duration-200"
                        style={{ width: `${pct}%` }}
                      />
                    </div>

                    <div className="flex items-center justify-end gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-7 text-[11px]"
                        disabled={taskBusyId === dl.projectId}
                        onClick={() => void handleCancelDownload(dl.projectId)}
                      >
                        <Square className="h-3 w-3" />
                        取消下载
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        className="h-7 text-[11px]"
                        onClick={() =>
                          handleEnterProject(dl.projectId, "ingest", "pubmed")
                        }
                      >
                        进入项目
                        <ArrowRight className="h-3 w-3" />
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              );
            })}

            {/* Active / Paused AI Batches */}
            {mergedBatches.map((batch) => {
              const projName =
                projectNameMap.get(batch.projectId) ?? "AI 批量分析项目";
              const isRunning = batch.status === "running";
              const isStage1 = batch.activeStage === "metrics";
              const queueTotal = batch.runQueueTotal ?? batch.analysisTotal;
              const queueDone = batch.runQueueDone ?? batch.analysisDone;
              const done = isStage1 ? batch.metricsDone : queueDone;
              const total = isStage1 ? batch.metricsTotal : queueTotal;
              const pct =
                total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;

              return (
                <Card
                  key={`batch-${batch.projectId}`}
                  className={cn(
                    isRunning
                      ? "border-[var(--accent-primary)]/35"
                      : "border-[var(--status-warning)]/35",
                  )}
                >
                  <CardContent className="space-y-2.5 p-4">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-xs font-semibold">
                            {projName}
                          </span>
                          <Badge
                            variant={isRunning ? "default" : "warning"}
                            className="text-[10px]"
                          >
                            {isRunning
                              ? isStage1
                                ? "阶段一 · 期刊指标"
                                : "阶段二 · AI 分析中"
                              : "已暂停待续跑"}
                          </Badge>
                        </div>
                        <p className="mt-1 truncate text-[11px] text-[var(--text-muted)]">
                          {isRunning
                            ? batch.currentPaperTitle ||
                              "正在并发执行结构化分析…"
                            : formatPauseReason(batch.pauseReason)}
                        </p>
                      </div>
                      <span className="font-mono-code shrink-0 text-xs font-semibold">
                        {done} / {total}
                      </span>
                    </div>

                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                      <div
                        className={cn(
                          "h-full rounded-full transition-[width] duration-200",
                          isRunning
                            ? "bg-[var(--accent-primary)]"
                            : "bg-[var(--status-warning)]",
                        )}
                        style={{ width: `${pct}%` }}
                      />
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono-code text-[11px] text-[var(--text-muted)]">
                        累计费用{" "}
                        {formatCostByCurrency(
                          batch.costByCurrency,
                          batch.estimatedCostUsd,
                          batch.costCurrency ?? "USD",
                        )}
                      </span>
                      <div className="flex items-center gap-2">
                        {isRunning ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-7 text-[11px]"
                            disabled={taskBusyId === batch.projectId}
                            onClick={() => void handlePauseBatch(batch.projectId)}
                          >
                            <Pause className="h-3 w-3" />
                            暂停
                          </Button>
                        ) : (
                          <Button
                            type="button"
                            size="sm"
                            className="h-7 text-[11px]"
                            disabled={taskBusyId === batch.projectId}
                            onClick={() => void handleResumeBatch(batch.projectId)}
                          >
                            <Play className="h-3 w-3" />
                            一键继续
                          </Button>
                        )}
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-7 text-[11px]"
                          onClick={() =>
                            handleEnterProject(batch.projectId, "analyze")
                          }
                        >
                          进入项目
                          <ArrowRight className="h-3 w-3" />
                        </Button>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        </section>
      )}

      {/* Recent Active Projects Grid */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            最近活跃项目
          </h2>
          <span className="text-[11px] text-[var(--text-muted)]">
            共 {recentProjects.length} 个项目
          </span>
        </div>

        {recentProjects.length === 0 ? (
          <Card>
            <CardContent className="flex flex-col items-center justify-center py-12 text-center">
              <FolderKanban className="h-8 w-8 text-[var(--text-muted)]/60" />
              <h3 className="mt-3 text-sm font-semibold">还没有文献项目</h3>
              <p className="mt-1 max-w-md text-xs text-[var(--text-muted)]">
                直接从 PubMed 在线检索下载，或导入本地 RIS / BibTeX / Web of Science / ScienceDirect 文献开始结构化分析。
              </p>
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  onClick={() => openQuickCreate("pubmed")}
                >
                  <Search className="h-3.5 w-3.5" />
                  新建 PubMed 检索
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => openQuickCreate("local")}
                >
                  <FileUp className="h-3.5 w-3.5" />
                  导入本地文献
                </Button>
              </div>
            </CardContent>
          </Card>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
            {recentProjects.map((project) => {
              const total = project.paperCount;
              const analyzed = Math.min(total, project.analyzedCount);
              const pct = total > 0 ? Math.round((analyzed / total) * 100) : 0;
              const translated = project.translatedCount ?? 0;
              const isDownloading =
                Boolean(activeDownloads[project.id]) ||
                project.status === "downloading";

              return (
                <Card
                  key={project.id}
                  className="group transition-colors hover:border-[var(--border-strong)]"
                >
                  <CardContent className="flex h-full flex-col justify-between gap-3 p-4">
                    <div className="space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="line-clamp-1 text-sm font-semibold tracking-tight">
                          {project.name}
                        </h3>
                        <Badge
                          variant="outline"
                          className="shrink-0 text-[10px]"
                        >
                          {sourceModeLabel(project.sourceMode)}
                        </Badge>
                      </div>

                      {project.executedQuery ? (
                        <p className="font-mono-code line-clamp-1 text-[11px] text-[var(--text-muted)]">
                          {project.executedQuery}
                        </p>
                      ) : project.description ? (
                        <p className="line-clamp-1 text-[11px] text-[var(--text-muted)]">
                          {project.description}
                        </p>
                      ) : null}

                      {/* Progress bar */}
                      <div className="space-y-1 pt-1">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="text-[var(--text-secondary)]">
                            AI 已分析{" "}
                            <strong className="font-mono-code text-[var(--text-primary)]">
                              {analyzed}/{total}
                            </strong>
                            {translated > 0 && (
                              <span className="ml-2 text-[var(--text-muted)]">
                                · 已译 {translated}
                              </span>
                            )}
                          </span>
                          <span className="font-mono-code text-[10px] text-[var(--text-muted)]">
                            {pct}%
                          </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                          <div
                            className="h-full rounded-full bg-[var(--accent-primary)] transition-[width] duration-200"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2.5 text-[11px]">
                      <div className="flex flex-wrap items-center gap-2 text-[var(--text-muted)]">
                        {isDownloading && (
                          <Badge variant="default" className="text-[10px]">
                            下载中
                          </Badge>
                        )}
                        {project.status === "running" && (
                          <Badge variant="default" className="text-[10px]">
                            分析中
                          </Badge>
                        )}
                        {project.status === "paused" && (
                          <Badge variant="warning" className="text-[10px]">
                            已暂停
                          </Badge>
                        )}
                        <span className="font-mono-code">
                          {formatCostByCurrency(project.costByCurrency, 0)}
                        </span>
                        <span className="text-[10px] opacity-80">
                          {formatShortDate(project.updatedAt)}
                        </span>
                      </div>

                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-7 px-2 text-xs text-[var(--accent-primary)]"
                        onClick={() => handleEnterProject(project.id)}
                      >
                        进入项目
                        <ArrowRight className="h-3 w-3" />
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}
      </section>

      {/* Quick Create Project Dialog for PubMed / Local Import */}
      <Dialog
        open={Boolean(quickCreateMode)}
        onOpenChange={(open) => {
          if (!open) setQuickCreateMode(null);
        }}
      >
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>
              {quickCreateMode === "pubmed"
                ? "新建 PubMed 检索项目"
                : "新建本地文献导入项目"}
            </DialogTitle>
            <DialogDescription>
              创建后将直接进入步骤 1「文献采集」，可立即开始检索或导入。
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(e) => void handleQuickCreateSubmit(e)}
            className="space-y-3"
          >
            <div className="space-y-1.5">
              <Label htmlFor="quick-project-name">项目名称</Label>
              <Input
                id="quick-project-name"
                value={quickName}
                onChange={(e) => setQuickName(e.target.value)}
                autoFocus
                required
              />
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setQuickCreateMode(null)}
              >
                取消
              </Button>
              <Button type="submit" disabled={creating || !quickName.trim()}>
                {creating && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                创建并进入
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function StatCard({
  icon,
  label,
  value,
  unit,
  hint,
  loading,
}: {
  icon: React.ReactNode;
  label: string;
  value: number;
  unit: string;
  hint: string;
  loading: boolean;
}) {
  return (
    <Card>
      <CardContent className="flex items-start justify-between gap-3 p-4">
        <div className="space-y-1">
          <div className="text-[11px] font-medium text-[var(--text-muted)]">
            {label}
          </div>
          <div className="flex items-baseline gap-1">
            {loading ? (
              <Loader2 className="h-4 w-4 animate-spin text-[var(--text-muted)]" />
            ) : (
              <span className="font-mono-code text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
                {value.toLocaleString()}
              </span>
            )}
            <span className="text-xs text-[var(--text-muted)]">{unit}</span>
          </div>
          <div className="text-[11px] text-[var(--text-muted)]">{hint}</div>
        </div>
        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 p-2">
          {icon}
        </div>
      </CardContent>
    </Card>
  );
}
