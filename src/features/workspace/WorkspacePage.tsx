import * as React from "react";
import {
  AlertCircle,
  Archive,
  ArrowRight,
  Award,
  BookOpen,
  CheckCircle2,
  Cpu,
  Database,
  Download,
  FolderPlus,
  Layers,
  Loader2,
  Pause,
  Play,
  Plus,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { useTranslation } from "react-i18next";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useToast } from "@/components/ui/toast";
import { BatchConfirmDialog } from "@/features/workspace/BatchConfirmDialog";
import { BatchMonitorPanel } from "@/features/workspace/BatchMonitorPanel";
import { DataQualityPanel } from "@/features/workspace/DataQualityPanel";
import { ExportDialog } from "@/features/workspace/ExportDialog";
import { MetricsPickerDialog } from "@/features/workspace/MetricsPickerDialog";
import { PaperDetailDrawer } from "@/features/workspace/PaperDetailDrawer";
import { PaperReviewTable } from "@/features/workspace/PaperReviewTable";
import { formatSourceTypeLabel } from "@/lib/quality";
import { sanitizeFileName } from "@/lib/reviewHelpers";
import { api } from "@/lib/tauri";
import { extractErrorMessage } from "@/lib/utils";
import { useAppStore } from "@/stores/useAppStore";
import { useProjectStore } from "@/stores/useProjectStore";
import type {
  BatchAnalysisOptions,
  ExportScope,
  ScreeningStatus,
} from "@/types/ipc";

export function WorkspacePage() {
  const { t } = useTranslation();
  const {
    settings,
    secretBackend,
    providers,
    templates,
    metricCatalog,
    counts,
    setActiveSection,
    openSettingsTab,
    setOnboardingOpen,
  } = useAppStore();
  const {
    projects,
    projectDetail,
    papers,
    papersLoading,
    journalMetrics,
    batchSnapshot,
    reviewFilter,
    selectedPaperIds,
    selectedPaperId,
    selectedPaperDetail,
    selectedPaperAnalysis,
    paperDetailLoading,
    createProject,
    updateProject,
    setReviewFilter,
    resetReviewFilter,
    fetchPapersForActiveProject,
    togglePaperSelection,
    setSelectedPaperIds,
    clearPaperSelection,
    selectPaper,
    updateScreening,
    savePaperEdits,
    resetPaperEdits,
    removePapersFromActiveProject,
    refreshJournalMetrics,
    applyBatchSnapshot,
  } = useProjectStore();
  const { pushToast } = useToast();

  const [metricsDialogOpen, setMetricsDialogOpen] = React.useState(false);
  const [batchConfirmOpen, setBatchConfirmOpen] = React.useState(false);
  const [exportDialogOpen, setExportDialogOpen] = React.useState(false);
  const [exportInitialScope, setExportInitialScope] = React.useState<
    ExportScope | undefined
  >(undefined);
  const [exportingBundle, setExportingBundle] = React.useState(false);

  const filterKey = JSON.stringify(reviewFilter);
  const activeProjectId = projectDetail?.project.id ?? null;
  const lastFetchedFilterRef = React.useRef<{
    projectId: string | null;
    filterKey: string;
  }>({ projectId: null, filterKey });

  // Debounced multi-dimensional filter refresh (P2-7: skip redundant double fetch on project switch)
  React.useEffect(() => {
    if (!activeProjectId) return;
    if (lastFetchedFilterRef.current.projectId !== activeProjectId) {
      lastFetchedFilterRef.current = { projectId: activeProjectId, filterKey };
      return;
    }
    if (lastFetchedFilterRef.current.filterKey === filterKey) return;
    lastFetchedFilterRef.current = { projectId: activeProjectId, filterKey };
    const timer = window.setTimeout(() => {
      void fetchPapersForActiveProject();
    }, 180);
    return () => window.clearTimeout(timer);
  }, [activeProjectId, filterKey, fetchPapersForActiveProject]);

  const handleTemplateSwitch = async (templateId: string) => {
    if (!projectDetail) return;
    try {
      const updated = await updateProject(projectDetail.project.id, {
        templateId,
      });
      pushToast({
        title: `已切换绑定模板：${updated.templateName ?? ""}`,
        description:
          updated.reusedCacheCount > 0
            ? `已自动匹配 ${updated.reusedCacheCount} 篇跨项目同模板分析缓存`
            : "已同步更新当前项目模板缓存绑定状态",
        variant: "success",
      });
    } catch (err) {
      pushToast({
        title: "切换模板失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    }
  };

  const handleSaveSelectedMetrics = async (selectedMetrics: string[]) => {
    if (!projectDetail) return;
    try {
      await updateProject(projectDetail.project.id, { selectedMetrics });
      pushToast({
        title: `已更新项目期刊指标配置（${selectedMetrics.length} 项）`,
        variant: "success",
      });
    } catch (err) {
      pushToast({
        title: "保存指标配置失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    }
  };

  const handleStartBatch = async (options: BatchAnalysisOptions) => {
    if (!projectDetail) return;
    try {
      const snap = await api.startBatchAnalysis(
        projectDetail.project.id,
        options,
      );
      applyBatchSnapshot(snap);
      pushToast({
        title: "批量分析任务已启动",
        variant: "success",
      });
    } catch (err) {
      pushToast({
        title: "启动批量分析失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    }
  };

  const handlePauseBatch = async () => {
    if (!projectDetail) return;
    try {
      await api.pauseBatchAnalysis(projectDetail.project.id);
      pushToast({
        title: "正在安全暂停批量任务…",
        variant: "default",
      });
    } catch (err) {
      pushToast({
        title: "暂停失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    }
  };

  const handleResumeBatch = async () => {
    if (!projectDetail) return;
    try {
      const snap = await api.resumeBatchAnalysis(projectDetail.project.id);
      applyBatchSnapshot(snap);
      pushToast({ title: "已继续运行未完成篇目", variant: "success" });
    } catch (err) {
      pushToast({
        title: "恢复运行失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    }
  };

  const handleRetryFailed = async (includeUnknown: boolean) => {
    if (!projectDetail) return;
    try {
      const snap = await api.retryFailedPapers(
        projectDetail.project.id,
        includeUnknown,
      );
      applyBatchSnapshot(snap);
      pushToast({ title: "已启动重跑失败篇目", variant: "success" });
    } catch (err) {
      pushToast({
        title: "重跑失败篇目出错",
        description: extractErrorMessage(err),
        variant: "error",
      });
    }
  };

  const handleForceRerunSingle = async (paperId: string) => {
    if (!projectDetail) return;
    try {
      const snap = await api.rerunSinglePaper(
        projectDetail.project.id,
        paperId,
      );
      applyBatchSnapshot(snap);
      pushToast({
        title: "已提交单篇强制重跑（不影响其他项目快照）",
        variant: "success",
      });
    } catch (err) {
      pushToast({
        title: "单篇重跑失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    }
  };

  const handleBulkScreening = React.useCallback(
    async (paperIds: string[], status: ScreeningStatus, note?: string) => {
      try {
        await updateScreening(paperIds, status, note);
        if (paperIds.length > 1) {
          pushToast({
            title: `已批量更新 ${paperIds.length} 篇文献初筛状态`,
            variant: "success",
          });
        }
      } catch (err) {
        pushToast({
          title: "更新初筛状态失败",
          description: extractErrorMessage(err),
          variant: "error",
        });
      }
    },
    [pushToast, updateScreening],
  );

  const handleSavePaperEdits = async (
    paperId: string,
    editedJson?: Record<string, unknown> | null,
    editedTitleZh?: string | null,
    editedAbstractZh?: string | null,
  ) => {
    try {
      await savePaperEdits(paperId, editedJson, editedTitleZh, editedAbstractZh);
      pushToast({
        title: "人工修订已保存（本项目独立副本）",
        variant: "success",
      });
    } catch (err) {
      pushToast({
        title: "保存人工修订失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    }
  };

  const handleResetPaperEdits = async (paperId: string) => {
    try {
      await resetPaperEdits(paperId);
      pushToast({
        title: "已还原为 AI 原始提取结果",
        variant: "default",
      });
    } catch (err) {
      pushToast({
        title: "还原 AI 原值失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    }
  };

  const handleRemovePapers = async (paperIds: string[]) => {
    try {
      const removed = await removePapersFromActiveProject(paperIds);
      pushToast({
        title: `已将 ${removed} 篇文献移出当前项目`,
        variant: "default",
      });
    } catch (err) {
      pushToast({
        title: "移出文献失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    }
  };

  const handleExportProjectBundle = async () => {
    if (!projectDetail) return;
    const date = new Date().toISOString().slice(0, 10);
    const base = `${sanitizeFileName(projectDetail.project.name, "project")}-${date}`;
    const outputPath = await api.chooseBackupSavePath(base);
    if (!outputPath) return;

    setExportingBundle(true);
    try {
      const res = await api.exportProjectBundle(
        projectDetail.project.id,
        outputPath,
      );
      pushToast({
        title: "单项目无密钥分享包导出成功",
        description: `含 ${res.counts.papers} 篇文献、${res.counts.analysisResults} 条分析与 ${res.counts.journalMetricsCache} 条期刊缓存（零密钥）`,
        variant: "success",
      });
    } catch (err) {
      pushToast({
        title: "导出项目分享包失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    } finally {
      setExportingBundle(false);
    }
  };

  const handleQuickCreateProject = async () => {
    try {
      await createProject({
        name: `科研项目 ${projects.length + 1}`,
        sourceMode: "pubmed_online",
        templateId: templates[0]?.id,
        downloadLimit: settings.defaultDownloadLimit || 20,
      });
      pushToast({
        title: "已新建项目，可开始检索或导入文献",
        variant: "success",
      });
    } catch (err) {
      pushToast({
        title: "新建项目失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    }
  };

  // Active Project Workspace View
  if (projectDetail) {
    const { project, quality } = projectDetail;
    const sourceKeys = Object.keys(quality.sourceBreakdown);
    const isBatchRunning =
      batchSnapshot?.status === "running" || project.status === "running";
    const isBatchPaused =
      batchSnapshot?.status === "paused" || project.status === "paused";
    // P1-1: Prefer backend-returned projectDetail.boundTemplate so frozen v1 templates stay visible after v2 upgrade
    const boundTemplate =
      projectDetail.boundTemplate ??
      templates.find((tpl) => tpl.id === project.templateId) ??
      null;
    const isFrozenHistoricalTemplate = Boolean(
      boundTemplate && !templates.some((tpl) => tpl.id === boundTemplate.id),
    );

    return (
      <div className="mx-auto flex h-full max-w-7xl flex-col gap-3.5">
        {/* Project Header Toolbar */}
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="truncate text-lg font-semibold tracking-tight">
                {project.name}
              </h1>
              <Badge variant="outline">
                {formatSourceTypeLabel(project.sourceMode)}
              </Badge>
              <Badge variant="secondary">{project.paperCount} 篇文献</Badge>
              {project.analyzedCount > 0 && (
                <Badge variant="success">
                  已分析 {project.analyzedCount}/{project.paperCount}
                </Badge>
              )}
              {project.includeCount > 0 && (
                <Badge variant="default">已纳入 {project.includeCount}</Badge>
              )}
            </div>
            {project.description && (
              <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                {project.description}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="w-44">
              <Select
                value={project.templateId ?? ""}
                onValueChange={(val) => void handleTemplateSwitch(val)}
              >
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue placeholder="绑定提取模板" />
                </SelectTrigger>
                <SelectContent>
                  {isFrozenHistoricalTemplate && boundTemplate && (
                    <SelectItem value={boundTemplate.id}>
                      {boundTemplate.name} (v{boundTemplate.version} · 已冻结旧版)
                    </SelectItem>
                  )}
                  {templates.map((tpl) => (
                    <SelectItem key={tpl.id} value={tpl.id}>
                      {tpl.name} (v{tpl.version})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setMetricsDialogOpen(true)}
            >
              <Award className="h-3.5 w-3.5" />
              指标 ({project.selectedMetrics.length})
            </Button>

            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={project.paperCount === 0}
              onClick={() => {
                setExportInitialScope(undefined);
                setExportDialogOpen(true);
              }}
            >
              <Download className="h-3.5 w-3.5" />
              导出文献
            </Button>

            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={exportingBundle}
              onClick={() => void handleExportProjectBundle()}
              title="导出当前项目及其文献、模板、分析结果与期刊缓存为无密钥 .scholarmind.zip 分享包"
            >
              {exportingBundle ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Archive className="h-3.5 w-3.5" />
              )}
              导出项目包
            </Button>

            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setActiveSection("search")}
            >
              <Plus className="h-3.5 w-3.5" />
              检索 / 导入
            </Button>

            {isBatchRunning ? (
              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={() => void handlePauseBatch()}
              >
                <Pause className="h-3.5 w-3.5" />
                暂停分析
              </Button>
            ) : isBatchPaused ? (
              <Button
                type="button"
                size="sm"
                onClick={() => void handleResumeBatch()}
              >
                <Play className="h-3.5 w-3.5" />
                一键继续
              </Button>
            ) : (
              <Button
                type="button"
                size="sm"
                disabled={project.paperCount === 0}
                onClick={() => setBatchConfirmOpen(true)}
              >
                <Play className="h-3.5 w-3.5" />
                批量分析
              </Button>
            )}
          </div>
        </div>

        {/* Two-stage Real-time Batch Monitor Panel */}
        {batchSnapshot && (
          <BatchMonitorPanel
            snapshot={batchSnapshot}
            onPause={() => void handlePauseBatch()}
            onResume={() => void handleResumeBatch()}
            onRetryFailed={(inc) => void handleRetryFailed(inc)}
          />
        )}

        {/* Data Quality Audit Card */}
        <DataQualityPanel audit={quality} />

        {/* Virtualized Multi-Dim Review Table + Screening/CoW Edit Detail Drawer */}
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_420px]">
          <PaperReviewTable
            project={project}
            sourceKeys={sourceKeys}
            papers={papers}
            loading={papersLoading}
            filter={reviewFilter}
            selectedPaperId={selectedPaperId}
            selectedPaperIds={selectedPaperIds}
            metricCatalog={metricCatalog}
            onFilterChange={setReviewFilter}
            onResetFilter={resetReviewFilter}
            onSelectPaper={(pid) => void selectPaper(pid)}
            onToggleSelect={togglePaperSelection}
            onSelectAllFiltered={setSelectedPaperIds}
            onClearSelection={clearPaperSelection}
            onBulkScreening={(ids, status) =>
              void handleBulkScreening(ids, status)
            }
            onBulkRemove={(ids) => void handleRemovePapers(ids)}
            onExportSelected={() => {
              setExportInitialScope("selected");
              setExportDialogOpen(true);
            }}
            onGoToSearch={() => setActiveSection("search")}
          />

          <PaperDetailDrawer
            detail={selectedPaperDetail}
            analysisDetail={selectedPaperAnalysis}
            journalMetrics={
              selectedPaperId ? (journalMetrics[selectedPaperId] ?? null) : null
            }
            metricCatalog={metricCatalog}
            boundTemplate={boundTemplate}
            loading={paperDetailLoading}
            onClose={() => void selectPaper(null)}
            onUpdateScreening={(pid, status, note) =>
              handleBulkScreening([pid], status, note)
            }
            onSavePaperEdits={handleSavePaperEdits}
            onResetPaperEdits={handleResetPaperEdits}
            onForceRerun={(pid) => void handleForceRerunSingle(pid)}
            onRemoveFromProject={(pid) => void handleRemovePapers([pid])}
          />
        </div>

        {/* Modals */}
        <MetricsPickerDialog
          open={metricsDialogOpen}
          onOpenChange={setMetricsDialogOpen}
          catalog={metricCatalog}
          selected={project.selectedMetrics}
          onSave={handleSaveSelectedMetrics}
        />

        <BatchConfirmDialog
          open={batchConfirmOpen}
          onOpenChange={setBatchConfirmOpen}
          projectId={project.id}
          onConfirmStart={handleStartBatch}
          onGoToSettings={() => openSettingsTab("slots")}
        />

        <ExportDialog
          open={exportDialogOpen}
          onOpenChange={setExportDialogOpen}
          project={project}
          filter={reviewFilter}
          filteredCount={papers.length}
          selectedPaperIds={selectedPaperIds}
          initialScope={exportInitialScope}
          metricCatalog={metricCatalog}
          boundTemplate={boundTemplate}
          journalMetrics={journalMetrics}
          hasEasyscholarKey={settings.hasEasyscholarKey}
          onRefreshJournalMetrics={() => refreshJournalMetrics(project.id)}
          onOpenEasyScholarSettings={() => openSettingsTab("datasources")}
        />
      </div>
    );
  }

  // Empty Workspace Readiness View (when no project exists yet)
  const queryProvider = providers.find(
    (p) => p.id === settings.queryGenerationSlot?.providerId,
  );
  const batchProvider = providers.find(
    (p) => p.id === settings.batchAnalysisSlot?.providerId,
  );

  const readinessItems = [
    {
      label: "AI 接入商与安全密钥",
      ready: providers.some((p) => !p.requiresApiKey || p.hasApiKey),
      detail:
        providers.length > 0
          ? `已配置 ${providers.length} 个接入商`
          : "尚未添加 AI 接入商",
      action: () => openSettingsTab("providers"),
    },
    {
      label: "检索式生成模型槽位",
      ready: Boolean(settings.queryGenerationSlot),
      detail: settings.queryGenerationSlot
        ? `${queryProvider?.name ?? "已绑定"} · ${settings.queryGenerationSlot.modelId}`
        : "未选定检索式生成模型",
      action: () => openSettingsTab("slots"),
    },
    {
      label: "批量文献分析模型槽位",
      ready: Boolean(settings.batchAnalysisSlot),
      detail: settings.batchAnalysisSlot
        ? `${batchProvider?.name ?? "已绑定"} · ${settings.batchAnalysisSlot.modelId}`
        : "未选定批量分析模型",
      action: () => openSettingsTab("slots"),
    },
    {
      label: "PubMed & EasyScholar 数据源",
      ready: Boolean(settings.pubmedEmail),
      detail: [
        settings.pubmedEmail
          ? `邮箱：${settings.pubmedEmail}`
          : "未填 PubMed 邮箱",
        settings.hasNcbiApiKey ? "NCBI Key 已存" : "匿名 3 req/s",
        settings.hasEasyscholarKey ? "EasyScholar 已存" : "EasyScholar 未配",
      ].join(" · "),
      action: () => openSettingsTab("datasources"),
    },
  ];

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight">
            {t("workspace.title")}
          </h1>
          <p className="mt-0.5 text-xs text-[var(--text-muted)]">
            {t("workspace.subtitle")}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => setOnboardingOpen(true)}
          >
            <Sparkles className="h-3.5 w-3.5" />
            {t("workspace.openWizard")}
          </Button>
          <Button size="sm" onClick={() => void handleQuickCreateProject()}>
            <FolderPlus className="h-3.5 w-3.5" />
            新建文献项目
          </Button>
        </div>
      </div>

      {/* Key Metric Strip */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <MetricCard
          icon={<Layers className="h-4 w-4 text-[var(--accent-primary)]" />}
          label="文献项目"
          value={String(projects.length)}
          hint="支持多项目独立切换"
        />
        <MetricCard
          icon={<Database className="h-4 w-4 text-[var(--accent-primary)]" />}
          label="全局文献主库"
          value={String(counts.papers)}
          hint="UUIDv7 · 三层去重引擎"
        />
        <MetricCard
          icon={<BookOpen className="h-4 w-4 text-[var(--accent-primary)]" />}
          label="科研提取模板"
          value={String(templates.length)}
          hint="内置 + 自定义可视化编辑"
        />
        <MetricCard
          icon={<ShieldCheck className="h-4 w-4 text-[var(--status-success)]" />}
          label="密钥存储后端"
          value={
            secretBackend?.activeBackend === "os_keychain"
              ? "系统钥匙串"
              : "加密保险箱"
          }
          hint="零明文落盘"
        />
      </div>

      <Card>
        <CardHeader>
          <div className="flex items-center justify-between gap-2">
            <div>
              <CardTitle>{t("workspace.readinessTitle")}</CardTitle>
              <CardDescription className="mt-0.5">
                完成配置后即可检索/导入文献、启动两阶段并发批量 AI 提取，并在虚拟化审阅工作台中筛选、人工修订与导出。
              </CardDescription>
            </div>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setActiveSection("search")}
            >
              前往检索与导入
              <ArrowRight className="h-3.5 w-3.5" />
            </Button>
          </div>
        </CardHeader>
        <CardContent className="divide-y divide-[var(--border-subtle)]">
          {readinessItems.map((item) => (
            <div
              key={item.label}
              className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
            >
              <div className="flex items-start gap-2.5">
                {item.ready ? (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--status-success)]" />
                ) : (
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--status-warning)]" />
                )}
                <div>
                  <div className="text-[13px] font-medium">{item.label}</div>
                  <div className="text-xs text-[var(--text-muted)]">
                    {item.detail}
                  </div>
                </div>
              </div>
              <Button variant="ghost" size="sm" onClick={item.action}>
                {item.ready ? "调整" : "立即配置"}
                <ArrowRight className="h-3.5 w-3.5" />
              </Button>
            </div>
          ))}
        </CardContent>
      </Card>

      <Card className="border-dashed">
        <CardContent className="flex flex-col items-start justify-between gap-4 py-5 sm:flex-row sm:items-center">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <Cpu className="h-4 w-4 text-[var(--accent-primary)]" />
              开始第一个科研文献项目
            </div>
            <p className="max-w-2xl text-xs leading-relaxed text-[var(--text-muted)]">
              支持 PubMed 在线分片检索、6 格式本地导入、41 项 EasyScholar 指标缓存、可视化 JSON 模板、两阶段并发 AI 提取、键盘高速初筛、多格式导出与无密钥整库迁移。
            </p>
          </div>
          <Button size="sm" onClick={() => setActiveSection("search")}>
            开始检索或导入
            <ArrowRight className="h-3.5 w-3.5" />
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}

function MetricCard({
  icon,
  label,
  value,
  hint,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  hint: string;
}) {
  return (
    <Card>
      <CardContent className="py-4">
        <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
          <span>{label}</span>
          {icon}
        </div>
        <div className="mt-2 text-lg font-semibold tracking-tight">{value}</div>
        <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">{hint}</div>
      </CardContent>
    </Card>
  );
}
