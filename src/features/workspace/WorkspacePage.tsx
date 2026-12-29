import * as React from "react";
import {
  AlertCircle,
  ArrowRight,
  Award,
  BookOpen,
  CheckCircle2,
  Cpu,
  Database,
  FileText,
  FolderPlus,
  Layers,
  Loader2,
  Pause,
  Play,
  Plus,
  Search,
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
import { Input } from "@/components/ui/input";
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
import { MetricsPickerDialog } from "@/features/workspace/MetricsPickerDialog";
import { PaperDetailDrawer } from "@/features/workspace/PaperDetailDrawer";
import { getMetricShortLabel } from "@/lib/metrics";
import { formatSourceTypeLabel } from "@/lib/quality";
import { api } from "@/lib/tauri";
import { cn, extractErrorMessage } from "@/lib/utils";
import { useAppStore } from "@/stores/useAppStore";
import { useProjectStore } from "@/stores/useProjectStore";
import type { BatchAnalysisOptions, PaperSortBy } from "@/types/ipc";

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
    searchText,
    sourceFilter,
    sortBy,
    selectedPaperId,
    selectedPaperDetail,
    selectedPaperAnalysis,
    paperDetailLoading,
    createProject,
    updateProject,
    setSearchText,
    setSourceFilter,
    setSortBy,
    fetchPapersForActiveProject,
    refreshActiveProject,
    selectPaper,
    removePapersFromActiveProject,
    applyBatchSnapshot,
  } = useProjectStore();
  const { pushToast } = useToast();

  const [metricsDialogOpen, setMetricsDialogOpen] = React.useState(false);
  const [batchConfirmOpen, setBatchConfirmOpen] = React.useState(false);

  // Debounced search refresh
  React.useEffect(() => {
    if (!projectDetail) return;
    const timer = window.setTimeout(() => {
      void fetchPapersForActiveProject();
    }, 180);
    return () => window.clearTimeout(timer);
  }, [
    searchText,
    sourceFilter,
    sortBy,
    projectDetail?.project.id,
    fetchPapersForActiveProject,
    projectDetail,
  ]);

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
      const snap = await api.startBatchAnalysis(projectDetail.project.id, options);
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
      const snap = await api.rerunSinglePaper(projectDetail.project.id, paperId);
      applyBatchSnapshot(snap);
      pushToast({
        title: "已提交单篇强制重跑（不影响其他项目快照）",
        variant: "success",
      });
      window.setTimeout(() => {
        void refreshActiveProject();
        if (selectedPaperId === paperId) {
          void selectPaper(paperId);
        }
      }, 1200);
    } catch (err) {
      pushToast({
        title: "单篇重跑失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    }
  };

  const handleRemovePaper = async (paperId: string) => {
    try {
      await removePapersFromActiveProject([paperId]);
      pushToast({
        title: "已将文献移出当前项目",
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
    const boundTemplate =
      templates.find((tpl) => tpl.id === project.templateId) ?? null;

    const previewMetricKeys =
      project.selectedMetrics.length > 0
        ? project.selectedMetrics.slice(0, 4)
        : ["sciif", "sciUp", "ccf", "xdu"];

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
            </div>
            {project.description && (
              <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                {project.description}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="w-48">
              <Select
                value={project.templateId ?? ""}
                onValueChange={(val) => void handleTemplateSwitch(val)}
              >
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue placeholder="绑定提取模板" />
                </SelectTrigger>
                <SelectContent>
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
              期刊指标 ({project.selectedMetrics.length})
            </Button>

            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setActiveSection("search")}
            >
              <Plus className="h-3.5 w-3.5" />
              追加检索 / 导入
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
                开始批量分析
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

        {/* Split Literature List + Detail Drawer */}
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_410px]">
          <div className="flex min-h-[400px] flex-col overflow-hidden rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)]">
            {/* Search / Filter / Sort Bar */}
            <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] px-3.5 py-2.5">
              <div className="relative min-w-[200px] flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                <Input
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                  placeholder="搜索标题、作者、期刊、摘要、DOI 或 PMID…"
                  className="h-8 pl-8 text-xs"
                />
              </div>

              <div className="w-36">
                <Select value={sourceFilter} onValueChange={setSourceFilter}>
                  <SelectTrigger className="h-8 text-xs">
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

              <div className="w-32">
                <Select
                  value={sortBy}
                  onValueChange={(val) => setSortBy(val as PaperSortBy)}
                >
                  <SelectTrigger className="h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="imported_desc">最近导入</SelectItem>
                    <SelectItem value="year_desc">年份降序</SelectItem>
                    <SelectItem value="year_asc">年份升序</SelectItem>
                    <SelectItem value="title_asc">标题 A–Z</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            {/* Papers List */}
            <div className="flex-1 divide-y divide-[var(--border-subtle)] overflow-y-auto">
              {papersLoading ? (
                <div className="flex items-center justify-center py-12 text-xs text-[var(--text-muted)]">
                  <Loader2 className="mr-2 h-4 w-4 animate-spin text-[var(--accent-primary)]" />
                  正在加载项目文献…
                </div>
              ) : papers.length === 0 ? (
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
                      : "尝试清空关键词或切换来源过滤器。"}
                  </p>
                  {project.paperCount === 0 && (
                    <Button
                      size="sm"
                      className="mt-4"
                      onClick={() => setActiveSection("search")}
                    >
                      前往检索与导入
                      <ArrowRight className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </div>
              ) : (
                papers.map((paper) => {
                  const isSelected = paper.paperId === selectedPaperId;
                  const journal = paper.journalFull ?? paper.journalAbbr;
                  const paperMetrics = journalMetrics[paper.paperId];
                  const metricBadges = paperMetrics
                    ? previewMetricKeys
                        .map((k) => ({
                          key: k,
                          val: paperMetrics.metrics[k],
                        }))
                        .filter((x): x is { key: string; val: string } =>
                          Boolean(x.val),
                        )
                    : [];

                  return (
                    <button
                      key={paper.paperId}
                      type="button"
                      onClick={() => void selectPaper(paper.paperId)}
                      className={cn(
                        "w-full px-4 py-3 text-left transition-colors cursor-pointer",
                        isSelected
                          ? "bg-[var(--accent-soft)]/60"
                          : "hover:bg-[var(--bg-hover)]/50",
                      )}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="text-[13px] font-medium leading-snug text-[var(--text-primary)]">
                            {paper.title}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[var(--text-muted)]">
                            {paper.publicationYear && (
                              <span className="font-mono-code font-medium text-[var(--text-secondary)]">
                                {paper.publicationYear}
                              </span>
                            )}
                            {journal && (
                              <span className="max-w-[240px] truncate">
                                {journal}
                              </span>
                            )}
                            {paper.authors.length > 0 && (
                              <span className="max-w-[220px] truncate">
                                {paper.authors.slice(0, 3).join(", ")}
                                {paper.authors.length > 3 ? " et al." : ""}
                              </span>
                            )}
                          </div>

                          {metricBadges.length > 0 && (
                            <div className="mt-1.5 flex flex-wrap gap-1">
                              {metricBadges.map((mb) => (
                                <Badge
                                  key={mb.key}
                                  variant="secondary"
                                  className="px-1.5 py-0 text-[10px]"
                                >
                                  {getMetricShortLabel(mb.key, metricCatalog)}{" "}
                                  {mb.val}
                                </Badge>
                              ))}
                            </div>
                          )}
                        </div>

                        <div className="flex shrink-0 flex-col items-end gap-1">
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
                          <AnalysisStatusBadge
                            status={paper.analysisStatus}
                            reusedFromCache={paper.reusedFromCache}
                          />
                        </div>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          <PaperDetailDrawer
            detail={selectedPaperDetail}
            analysisDetail={selectedPaperAnalysis}
            journalMetrics={
              selectedPaperId ? journalMetrics[selectedPaperId] ?? null : null
            }
            metricCatalog={metricCatalog}
            boundTemplate={boundTemplate}
            loading={paperDetailLoading}
            onClose={() => void selectPaper(null)}
            onForceRerun={(pid) => void handleForceRerunSingle(pid)}
            onRemoveFromProject={(pid) => void handleRemovePaper(pid)}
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
        settings.pubmedEmail ? `邮箱：${settings.pubmedEmail}` : "未填 PubMed 邮箱",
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
                完成配置后即可检索/导入文献并启动两阶段并发批量 AI 提取与 41 项期刊指标评估。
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
              支持 PubMed 在线分片检索、6 格式本地导入、41 项 EasyScholar 指标缓存、可视化 JSON 模板与带熔断/休眠保护的两阶段并发 AI 提取。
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

function AnalysisStatusBadge({
  status,
  reusedFromCache,
}: {
  status: string | null;
  reusedFromCache: boolean;
}) {
  if (status === "succeeded" && reusedFromCache) {
    return (
      <Badge variant="success" className="text-[10px]">
        <Sparkles className="h-2.5 w-2.5" />
        缓存复用 · 零耗费
      </Badge>
    );
  }
  switch (status) {
    case "succeeded":
      return (
        <Badge variant="success" className="text-[10px]">
          已成功
        </Badge>
      );
    case "failed":
      return (
        <Badge variant="danger" className="text-[10px]">
          失败
        </Badge>
      );
    case "unknown_billed":
      return (
        <Badge variant="warning" className="text-[10px]">
          结果未知 · 可能已计费
        </Badge>
      );
    case "running":
      return (
        <Badge variant="default" className="text-[10px]">
          分析中…
        </Badge>
      );
    default:
      return (
        <Badge variant="secondary" className="text-[10px]">
          待分析
        </Badge>
      );
  }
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
