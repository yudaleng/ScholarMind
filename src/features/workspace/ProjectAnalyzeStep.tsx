import * as React from "react";
import {
  AlertTriangle,
  ArrowRight,
  BookMarked,
  CheckCircle2,
  Cpu,
  Database,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Terminal,
  XCircle,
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
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";
import { MetricsPickerDialog } from "@/features/workspace/MetricsPickerDialog";
import { formatPauseReason, getMetricShortLabel } from "@/lib/metrics";
import { formatCostByCurrency } from "@/lib/reviewHelpers";
import { api } from "@/lib/tauri";
import { cn, extractErrorMessage, getAllProviderModels } from "@/lib/utils";
import { useAppStore } from "@/stores/useAppStore";
import { useProjectStore } from "@/stores/useProjectStore";
import type { BatchPreparationSummary } from "@/types/ipc";

export function ProjectAnalyzeStep() {
  const {
    templates,
    providers,
    metricCatalog,
    settings,
    updateSettings,
    setActiveSection,
    openSettingsTab,
    loadDashboardSummary,
  } = useAppStore();
  const {
    projectDetail,
    batchSnapshot,
    updateProject,
    refreshJournalMetrics,
    refreshActiveProject,
    setProjectStep,
  } = useProjectStore();
  const { pushToast } = useToast();

  const project = projectDetail?.project ?? null;
  const boundTemplate = projectDetail?.boundTemplate ?? null;

  const [metricsPickerOpen, setMetricsPickerOpen] = React.useState(false);
  const [refreshingMetrics, setRefreshingMetrics] = React.useState(false);
  const [concurrency, setConcurrency] = React.useState<number>(
    settings.defaultConcurrency || 2,
  );
  const [includeTranslation, setIncludeTranslation] = React.useState<boolean>(
    project?.includeTranslation ?? settings.includeTranslationInAnalysis,
  );
  const [rerunMissingTranslation, setRerunMissingTranslation] =
    React.useState(false);

  // L8: Request sequence counter prevents stale prepareBatchAnalysis responses
  const prepSeqRef = React.useRef(0);
  const [prep, setPrep] = React.useState<BatchPreparationSummary | null>(null);
  const [prepLoading, setPrepLoading] = React.useState(false);
  const [prepError, setPrepError] = React.useState<string | null>(null);

  const [actionBusy, setActionBusy] = React.useState(false);
  const [actionError, setActionError] = React.useState<string | null>(null);

  const projectId = project?.id ?? null;
  const projectIncludeTranslation = project?.includeTranslation;
  React.useEffect(() => {
    if (!projectId) return;
    setIncludeTranslation(
      projectIncludeTranslation ?? settings.includeTranslationInAnalysis,
    );
    setConcurrency(settings.defaultConcurrency || 2);
    setRerunMissingTranslation(false);
    setActionError(null);
  }, [
    projectId,
    projectIncludeTranslation,
    settings.defaultConcurrency,
    settings.includeTranslationInAnalysis,
  ]);

  const loadPreparation = React.useCallback(async () => {
    if (!project) return;
    const seq = ++prepSeqRef.current;
    setPrepLoading(true);
    setPrepError(null);
    try {
      const summary = await api.prepareBatchAnalysis(project.id, {
        concurrency,
        timeoutSecs: settings.defaultTimeoutSecs,
        includeEasyscholar:
          settings.hasEasyscholarKey && project.selectedMetrics.length > 0,
        disableThinking: settings.disableThinkingForReasoningModels,
        includeTranslation,
        rerunMissingTranslation:
          includeTranslation && rerunMissingTranslation,
      });
      if (seq !== prepSeqRef.current) return;
      setPrep(summary);
    } catch (err) {
      if (seq !== prepSeqRef.current) return;
      setPrepError(extractErrorMessage(err));
    } finally {
      if (seq === prepSeqRef.current) {
        setPrepLoading(false);
      }
    }
  }, [
    project,
    concurrency,
    includeTranslation,
    rerunMissingTranslation,
    settings.defaultTimeoutSecs,
    settings.hasEasyscholarKey,
    settings.disableThinkingForReasoningModels,
  ]);

  React.useEffect(() => {
    void loadPreparation();
  }, [
    loadPreparation,
    project?.templateId,
    project?.paperCount,
    project?.selectedMetrics,
    settings.batchAnalysisSlot?.providerId,
    settings.batchAnalysisSlot?.modelId,
    providers,
  ]);

  if (!project) {
    return null;
  }

  const isRunning = batchSnapshot?.status === "running";
  const isPaused = batchSnapshot?.status === "paused";

  const currentBatchProvider = providers.find(
    (p) => p.id === settings.batchAnalysisSlot?.providerId,
  );
  const selectableProviders = providers.filter(
    (p) => p.isEnabled || p.id === settings.batchAnalysisSlot?.providerId,
  );
  const providerModels = currentBatchProvider
    ? getAllProviderModels(currentBatchProvider)
    : [];
  const modelChoices = Array.from(
    new Set([settings.batchAnalysisSlot?.modelId ?? "", ...providerModels].filter(Boolean)),
  );

  const handleChangeTemplate = async (templateId: string) => {
    try {
      await updateProject(project.id, { templateId });
      pushToast({ title: "已更新项目分析模板", variant: "success" });
    } catch (err) {
      pushToast({
        title: "切换模板失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    }
  };

  const handleToggleTranslation = async (checked: boolean) => {
    setIncludeTranslation(checked);
    if (!checked) setRerunMissingTranslation(false);
    try {
      await updateProject(project.id, { includeTranslation: checked });
    } catch (err) {
      pushToast({
        title: "保存翻译开关失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    }
  };

  const handleSaveMetrics = async (selectedMetrics: string[]) => {
    // M8: Do not swallow errors — rethrow so MetricsPickerDialog stays open and displays error
    await updateProject(project.id, { selectedMetrics });
    pushToast({
      title: `已保存 ${selectedMetrics.length} 项期刊指标`,
      variant: "success",
    });
  };

  const handleManualRefreshMetrics = async () => {
    setRefreshingMetrics(true);
    try {
      const res = await api.refreshProjectJournalMetrics(project.id, false);
      // M3: Refresh both journalMetrics cache map AND review table rows
      await refreshJournalMetrics(project.id);
      await loadPreparation();
      if (res.skippedNoKey) {
        pushToast({
          title: "未配置 EasyScholar Secret Key",
          description: "请先在「设置 → 数据源与指标」填写 EasyScholar Key。",
          variant: "error",
        });
      } else {
        pushToast({
          title: "期刊指标拉取完成",
          description: `共 ${res.totalUniqueJournals} 种期刊：命中缓存 ${res.cacheHits} · 新拉取 ${res.fetchedFromApi} · 未匹配 ${res.failedOrMissing}`,
          variant: "success",
        });
      }
    } catch (err) {
      pushToast({
        title: "补拉期刊指标失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    } finally {
      setRefreshingMetrics(false);
    }
  };

  const handleSwitchBatchProvider = async (providerId: string) => {
    const prov = providers.find((p) => p.id === providerId);
    const models = prov ? getAllProviderModels(prov) : [];
    try {
      await updateSettings({
        batchAnalysisSlot: {
          providerId,
          modelId: models[0] ?? "",
        },
      });
    } catch (err) {
      pushToast({
        title: "切换模型接入商失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    }
  };

  const handleSwitchBatchModel = async (modelId: string) => {
    if (!settings.batchAnalysisSlot?.providerId) return;
    try {
      await updateSettings({
        batchAnalysisSlot: {
          providerId: settings.batchAnalysisSlot.providerId,
          modelId,
        },
      });
    } catch (err) {
      pushToast({
        title: "切换分析模型失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    }
  };

  const handleStartOrResume = async (mode: "start" | "resume") => {
    setActionBusy(true);
    setActionError(null);
    const opts = {
      concurrency,
      timeoutSecs: settings.defaultTimeoutSecs,
      includeEasyscholar:
        settings.hasEasyscholarKey && project.selectedMetrics.length > 0,
      disableThinking: settings.disableThinkingForReasoningModels,
      includeTranslation,
      rerunMissingTranslation: includeTranslation && rerunMissingTranslation,
    };
    try {
      if (mode === "resume") {
        await api.resumeBatchAnalysis(project.id, opts);
        pushToast({ title: "已恢复批量 AI 分析", variant: "success" });
      } else {
        await api.startBatchAnalysis(project.id, opts);
        pushToast({ title: "已启动批量 AI 分析任务", variant: "success" });
      }
      void loadDashboardSummary().catch(() => {});
    } catch (err) {
      const msg = extractErrorMessage(err);
      setActionError(msg);
      pushToast({
        title: mode === "resume" ? "恢复分析失败" : "启动批量分析失败",
        description: msg,
        variant: "error",
      });
    } finally {
      setActionBusy(false);
    }
  };

  const handlePause = async () => {
    setActionBusy(true);
    setActionError(null);
    try {
      await api.pauseBatchAnalysis(project.id);
      void loadDashboardSummary().catch(() => {});
      pushToast({ title: "已发送安全暂停信号", variant: "default" });
    } catch (err) {
      const msg = extractErrorMessage(err);
      setActionError(msg);
      pushToast({ title: "暂停失败", description: msg, variant: "error" });
    } finally {
      setActionBusy(false);
    }
  };

  const handleRetryFailed = async (includeUnknown: boolean) => {
    setActionBusy(true);
    setActionError(null);
    try {
      await api.retryFailedPapers(project.id, includeUnknown);
      await refreshActiveProject();
      pushToast({ title: "已重新发起失败篇目分析", variant: "success" });
    } catch (err) {
      const msg = extractErrorMessage(err);
      setActionError(msg);
      pushToast({ title: "重试失败", description: msg, variant: "error" });
    } finally {
      setActionBusy(false);
    }
  };

  // M1: Unified Stage 2 progress metrics
  const queueTotal =
    batchSnapshot?.runQueueTotal ?? batchSnapshot?.analysisTotal ?? 0;
  const queueDone =
    batchSnapshot?.runQueueDone ?? batchSnapshot?.analysisDone ?? 0;
  const overallTotal =
    batchSnapshot?.projectTotalPapers ?? project.paperCount;
  const overallSucceeded =
    batchSnapshot?.projectSucceededTotal ?? project.analyzedCount;
  const stage1Pct =
    batchSnapshot && batchSnapshot.metricsTotal > 0
      ? Math.min(
          100,
          Math.round(
            (batchSnapshot.metricsDone / batchSnapshot.metricsTotal) * 100,
          ),
        )
      : 0;
  const stage2Pct =
    queueTotal > 0
      ? Math.min(100, Math.round((queueDone / queueTotal) * 100))
      : overallTotal > 0
        ? Math.min(100, Math.round((overallSucceeded / overallTotal) * 100))
        : 0;

  return (
    <div className="flex-1 overflow-y-auto px-6 py-5">
      <div className="mx-auto max-w-6xl space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold tracking-tight">
              步骤 2 · 分析配置与双阶段进度
            </h2>
            <p className="mt-0.5 text-xs text-[var(--text-muted)]">
              一屏完成提取模板、EasyScholar 指标、中文翻译与分析模型配置，同屏追踪实时进度与费用。
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setProjectStep("review")}
          >
            前往第 3 步论文表格
            <ArrowRight className="h-3.5 w-3.5" />
          </Button>
        </div>

        {/* ── Top Config Grid (2 columns) ── */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Left 7 cols: Template + EasyScholar + Model & Translation */}
          <div className="space-y-4 lg:col-span-7">
            {/* Template Config */}
            <Card>
              <CardHeader className="pb-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <BookMarked className="h-4 w-4 text-[var(--accent-primary)]" />
                    <CardTitle>结构化提取模板</CardTitle>
                    {boundTemplate?.isDeleted && (
                      <Badge variant="warning" className="text-[10px]">
                        已删除 · 只读快照
                      </Badge>
                    )}
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 text-xs"
                    onClick={() => setActiveSection("templates")}
                  >
                    管理 / 新建模板
                  </Button>
                </div>
              </CardHeader>
              <CardContent className="space-y-2.5">
                <Select
                  value={project.templateId ?? ""}
                  disabled={isRunning}
                  onValueChange={(v) => void handleChangeTemplate(v)}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="选择提取模板" />
                  </SelectTrigger>
                  <SelectContent>
                    {boundTemplate?.isDeleted && (
                      <SelectItem value={boundTemplate.id}>
                        {boundTemplate.name} (v{boundTemplate.version} · 已删除快照)
                      </SelectItem>
                    )}
                    {templates.map((tpl) => (
                      <SelectItem key={tpl.id} value={tpl.id}>
                        {tpl.name} (v{tpl.version} · {tpl.fields.length} 字段)
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>

                {boundTemplate && boundTemplate.fields.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {boundTemplate.fields.map((f) => (
                      <Badge
                        key={f.key}
                        variant="secondary"
                        className="text-[10px] font-normal"
                      >
                        {f.label}
                      </Badge>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>

            {/* EasyScholar 41 Metrics Config */}
            <Card>
              <CardHeader className="pb-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Database className="h-4 w-4 text-[var(--accent-primary)]" />
                    <CardTitle>EasyScholar 期刊指标（41 项可选）</CardTitle>
                    {!settings.hasEasyscholarKey && (
                      <Badge variant="secondary" className="text-[10px]">
                        未配 Key
                      </Badge>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 text-xs"
                      onClick={() => setMetricsPickerOpen(true)}
                    >
                      <SlidersHorizontal className="h-3 w-3" />
                      配置指标 ({project.selectedMetrics.length})
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      className="h-7 text-xs"
                      disabled={refreshingMetrics || isRunning || project.paperCount === 0}
                      onClick={() => void handleManualRefreshMetrics()}
                    >
                      {refreshingMetrics ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3 w-3" />
                      )}
                      立即补拉期刊指标
                    </Button>
                  </div>
                </div>
              </CardHeader>
              <CardContent className="space-y-2">
                {project.selectedMetrics.length === 0 ? (
                  <p className="text-xs text-[var(--text-muted)]">
                    当前未勾选期刊指标，批跑将跳过阶段一。点击「配置指标」可选择影响因子、JCR/中科院分区、CCF、西电等 41 项指标。
                  </p>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {project.selectedMetrics.map((key) => (
                      <Badge key={key} variant="outline" className="text-[11px]">
                        {getMetricShortLabel(key, metricCatalog)}
                      </Badge>
                    ))}
                  </div>
                )}
                {!settings.hasEasyscholarKey && (
                  <p className="text-[11px] text-[var(--text-muted)]">
                    如需实时拉取新期刊指标，请前往{" "}
                    <button
                      type="button"
                      className="text-[var(--accent-primary)] hover:underline cursor-pointer"
                      onClick={() => openSettingsTab("datasources")}
                    >
                      设置 → 数据源与指标
                    </button>{" "}
                    填写 EasyScholar Secret Key（不影响 AI 文献分析）。
                  </p>
                )}
              </CardContent>
            </Card>

            {/* Model Slot + Translation + Concurrency */}
            <Card>
              <CardHeader className="pb-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Cpu className="h-4 w-4 text-[var(--accent-primary)]" />
                    <CardTitle>模型槽位、中文翻译与并发</CardTitle>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 text-xs"
                    onClick={() => openSettingsTab("models")}
                  >
                    管理接入商
                  </Button>
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div className="space-y-1.5">
                    <Label className="text-xs">批量分析接入商</Label>
                    <Select
                      value={settings.batchAnalysisSlot?.providerId ?? ""}
                      disabled={isRunning}
                      onValueChange={(v) => void handleSwitchBatchProvider(v)}
                    >
                      <SelectTrigger className="h-8 text-xs">
                        <SelectValue placeholder="选择接入商" />
                      </SelectTrigger>
                      <SelectContent>
                        {selectableProviders.map((p) => (
                          <SelectItem key={p.id} value={p.id}>
                            {p.name}
                            {!p.isEnabled ? "（已停用）" : ""}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {currentBatchProvider && !currentBatchProvider.isEnabled && (
                      <p className="text-[11px] text-[var(--status-warning)]">
                        当前绑定接入商已停用，请切换或重新启用。
                      </p>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <Label className="text-xs">批量分析模型</Label>
                    <Select
                      value={settings.batchAnalysisSlot?.modelId ?? ""}
                      disabled={isRunning || !settings.batchAnalysisSlot?.providerId}
                      onValueChange={(v) => void handleSwitchBatchModel(v)}
                    >
                      <SelectTrigger className="h-8 font-mono-code text-xs">
                        <SelectValue placeholder="选择模型" />
                      </SelectTrigger>
                      <SelectContent>
                        {modelChoices.map((m) => (
                          <SelectItem key={m} value={m}>
                            {m}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="step2-concurrency" className="text-xs">
                      并发请求数 (1–10)
                    </Label>
                    <Input
                      id="step2-concurrency"
                      type="number"
                      min={1}
                      max={10}
                      disabled={isRunning}
                      className="h-8 font-mono-code text-xs"
                      value={concurrency}
                      onChange={(e) =>
                        setConcurrency(
                          Math.min(10, Math.max(1, Number(e.target.value) || 2)),
                        )
                      }
                    />
                  </div>
                </div>

                <div className="flex flex-col gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 p-3">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <div className="text-xs font-medium">
                        同步翻译标题与摘要（中文）
                      </div>
                      <div className="text-[11px] text-[var(--text-muted)]">
                        单次请求内一并生成中文标题与中文摘要，零额外请求次数。
                      </div>
                    </div>
                    <Switch
                      checked={includeTranslation}
                      disabled={isRunning}
                      onCheckedChange={(v) => void handleToggleTranslation(v)}
                    />
                  </div>

                  {includeTranslation &&
                    (prep?.missingTranslationCount ?? 0) > 0 && (
                      <label className="flex items-center gap-2 border-t border-[var(--border-subtle)] pt-2 text-xs text-[var(--text-secondary)] cursor-pointer">
                        <input
                          type="checkbox"
                          className="h-3.5 w-3.5 accent-[var(--accent-primary)]"
                          checked={rerunMissingTranslation}
                          disabled={isRunning}
                          onChange={(e) =>
                            setRerunMissingTranslation(e.target.checked)
                          }
                        />
                        <span>
                          为已有分析结果但缺少中文译文的{" "}
                          <strong className="font-mono-code">
                            {prep?.missingTranslationCount}
                          </strong>{" "}
                          篇文献补跑翻译（若单篇失败将完整保留原成功结果）
                        </span>
                      </label>
                    )}
                </div>
              </CardContent>
            </Card>
          </div>

          {/* Right 5 cols: Pre-flight Readiness & Cost Estimation + Primary Action */}
          <Card className="flex flex-col lg:col-span-5">
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between">
                <div>
                  <CardTitle>运行预检与费用估算</CardTitle>
                  <CardDescription>
                    自动跳过已完成与跨项目复用缓存篇目，透明预估 Token 成本
                  </CardDescription>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7"
                  disabled={prepLoading}
                  onClick={() => void loadPreparation()}
                  aria-label="刷新预检"
                >
                  <RefreshCw
                    className={cn("h-3.5 w-3.5", prepLoading && "animate-spin")}
                  />
                </Button>
              </div>
            </CardHeader>

            <CardContent className="flex flex-1 flex-col justify-between gap-4">
              {prepError ? (
                <div className="rounded-md border border-[var(--status-danger)]/35 bg-[var(--status-danger-bg)] p-3 text-xs text-[var(--status-danger)]">
                  预检失败：{prepError}
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <MiniMetric
                      label="项目总篇数"
                      value={prep?.totalPapers ?? project.paperCount}
                    />
                    <MiniMetric
                      label="已完成免跑"
                      value={prep?.alreadySucceeded ?? 0}
                    />
                    <MiniMetric
                      label="跨项目复用 · 零耗费"
                      value={prep?.crossProjectCacheHits ?? 0}
                      highlight="success"
                    />
                    <MiniMetric
                      label="本次待跑 AI"
                      value={prep?.pendingToRun ?? 0}
                      highlight="accent"
                    />
                  </div>

                  <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-3 text-xs space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[var(--text-muted)]">待查新期刊</span>
                      <span className="font-mono-code font-medium">
                        {prep?.uncachedUniqueJournals ?? 0} 种
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-[var(--text-muted)]">预估 Token</span>
                      <span className="font-mono-code font-medium">
                        {((prep?.estimatedPromptTokens ?? 0) +
                          (prep?.estimatedCompletionTokens ?? 0)).toLocaleString()}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-[var(--text-muted)]">预估费用</span>
                      <span className="font-mono-code font-semibold text-[var(--accent-primary)]">
                        {prep?.estimatedCost !== null &&
                        prep?.estimatedCost !== undefined
                          ? formatCostByCurrency(
                              undefined,
                              prep.estimatedCost,
                              prep.costCurrency ?? "USD",
                            )
                          : "按供应商实时计费"}
                      </span>
                    </div>
                  </div>

                  {/* Readiness Checks */}
                  {prep && prep.checks.length > 0 && (
                    <div className="space-y-1.5">
                      {prep.checks.map((chk) => (
                        <div
                          key={chk.key}
                          className="flex items-start gap-2 text-[11px]"
                        >
                          {chk.ok ? (
                            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--status-success)]" />
                          ) : (
                            <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--status-danger)]" />
                          )}
                          <div className="min-w-0">
                            <span className="font-medium">{chk.label}：</span>
                            <span className="text-[var(--text-muted)]">
                              {chk.detail}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <div className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
                {actionError && (
                  <div className="rounded-md border border-[var(--status-danger)]/35 bg-[var(--status-danger-bg)] px-3 py-2 text-xs text-[var(--status-danger)]">
                    {actionError}
                  </div>
                )}

                {isRunning ? (
                  <Button
                    type="button"
                    variant="destructive"
                    className="w-full"
                    disabled={actionBusy}
                    onClick={() => void handlePause()}
                  >
                    {actionBusy ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Pause className="h-4 w-4" />
                    )}
                    安全暂停批量任务
                  </Button>
                ) : isPaused ? (
                  <div className="flex flex-col gap-2">
                    <Button
                      type="button"
                      className="w-full"
                      disabled={actionBusy}
                      onClick={() => void handleStartOrResume("resume")}
                    >
                      {actionBusy ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Play className="h-4 w-4" />
                      )}
                      一键继续未完成篇目
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="w-full"
                      disabled={actionBusy || !prep?.canStart}
                      onClick={() => void handleStartOrResume("start")}
                    >
                      按新配置重新检查并启动
                    </Button>
                  </div>
                ) : (
                  <Button
                    type="button"
                    className="w-full"
                    disabled={actionBusy || !prep?.canStart}
                    onClick={() => void handleStartOrResume("start")}
                  >
                    {actionBusy ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Sparkles className="h-4 w-4" />
                    )}
                    开始批量 AI 分析
                  </Button>
                )}

                {!isRunning && (batchSnapshot?.failedCount ?? 0) > 0 && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="w-full"
                    disabled={actionBusy}
                    onClick={() => void handleRetryFailed(false)}
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    一键重跑 {batchSnapshot?.failedCount} 篇失败文献
                  </Button>
                )}
              </div>
            </CardContent>
          </Card>
        </div>

        {/* ── Real-Time Two-Stage Monitor & Logs ── */}
        {batchSnapshot && (
          <Card>
            <CardHeader className="pb-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <CardTitle>双阶段执行监控</CardTitle>
                  <Badge
                    variant={
                      isRunning
                        ? "default"
                        : isPaused
                          ? "warning"
                          : batchSnapshot.status === "completed"
                            ? "success"
                            : "secondary"
                    }
                  >
                    {isRunning
                      ? batchSnapshot.activeStage === "metrics"
                        ? "阶段一 · 期刊指标查询中"
                        : "阶段二 · AI 批量提取中"
                      : isPaused
                        ? "已安全暂停"
                        : batchSnapshot.status === "completed"
                          ? "本轮已完成"
                          : "就绪"}
                  </Badge>
                </div>

                <div className="flex flex-wrap items-center gap-3 font-mono-code text-xs text-[var(--text-muted)]">
                  <span>
                    项目总完成 {overallSucceeded}/{overallTotal}
                  </span>
                  <span>
                    Tokens{" "}
                    {(
                      batchSnapshot.totalPromptTokens +
                      batchSnapshot.totalCompletionTokens
                    ).toLocaleString()}
                  </span>
                  <span className="font-semibold text-[var(--text-primary)]">
                    累计费用{" "}
                    {formatCostByCurrency(
                      batchSnapshot.costByCurrency,
                      batchSnapshot.estimatedCostUsd,
                      batchSnapshot.costCurrency ?? "USD",
                    )}
                  </span>
                </div>
              </div>
            </CardHeader>

            <CardContent className="space-y-4">
              {isPaused && batchSnapshot.pauseReason && (
                <div className="flex items-center gap-2 rounded-md border border-[var(--status-warning)]/35 bg-[var(--status-warning-bg)] px-3 py-2 text-xs text-[var(--status-warning)]">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  <span>{formatPauseReason(batchSnapshot.pauseReason)}</span>
                </div>
              )}

              {/* Two Stage Progress Bars */}
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {/* Stage 1: EasyScholar */}
                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 p-3 space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium">
                      阶段一 · EasyScholar 期刊指标
                    </span>
                    <span className="font-mono-code text-[11px] text-[var(--text-muted)]">
                      {batchSnapshot.metricsSkipped
                        ? "已跳过"
                        : `${batchSnapshot.metricsDone} / ${batchSnapshot.metricsTotal}`}
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--border-default)]">
                    <div
                      className="h-full rounded-full bg-[var(--accent-primary)] transition-[width] duration-200"
                      style={{
                        width: `${batchSnapshot.metricsSkipped ? 100 : stage1Pct}%`,
                      }}
                    />
                  </div>
                  {isRunning &&
                    batchSnapshot.activeStage === "metrics" &&
                    batchSnapshot.currentPaperTitle && (
                      <div className="truncate text-[11px] text-[var(--text-muted)]">
                        正在查询：{batchSnapshot.currentPaperTitle}
                      </div>
                    )}
                </div>

                {/* Stage 2: AI Batch */}
                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 p-3 space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium">
                      阶段二 · AI 结构化提取队列
                    </span>
                    <span className="font-mono-code text-[11px] text-[var(--text-muted)]">
                      {queueTotal > 0
                        ? `本轮 ${queueDone} / ${queueTotal}`
                        : `累计 ${overallSucceeded} / ${overallTotal}`}
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--border-default)]">
                    <div
                      className="h-full rounded-full bg-[var(--status-success)] transition-[width] duration-200"
                      style={{ width: `${stage2Pct}%` }}
                    />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
                    <span>
                      成功 {batchSnapshot.succeededCount} · 复用{" "}
                      {batchSnapshot.cachedCount} · 失败{" "}
                      {batchSnapshot.failedCount}
                      {batchSnapshot.unknownBilledCount > 0
                        ? ` · 结果未知 ${batchSnapshot.unknownBilledCount}`
                        : ""}
                    </span>
                    {isRunning &&
                      batchSnapshot.activeStage === "analysis" &&
                      batchSnapshot.currentPaperTitle && (
                        <span className="max-w-[220px] truncate">
                          {batchSnapshot.currentPaperTitle}
                        </span>
                      )}
                  </div>
                </div>
              </div>

              {/* Top Failure Reasons */}
              {batchSnapshot.topFailureReasons.length > 0 && (
                <div className="rounded-lg border border-[var(--status-danger)]/30 bg-[var(--status-danger-bg)]/60 p-3 space-y-1.5">
                  <div className="text-xs font-medium text-[var(--status-danger)]">
                    失败原因汇总
                  </div>
                  <div className="space-y-1">
                    {batchSnapshot.topFailureReasons.map((item, idx) => (
                      <div
                        key={idx}
                        className="flex items-center justify-between gap-2 text-[11px]"
                      >
                        <span className="truncate text-[var(--text-primary)]">
                          {item.reason}
                        </span>
                        <Badge variant="danger" className="shrink-0 text-[10px]">
                          {item.count} 篇
                        </Badge>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Live Log Stream (last 200 entries) */}
              {batchSnapshot.logs.length > 0 && (
                <div className="space-y-1.5">
                  <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-muted)]">
                    <Terminal className="h-3.5 w-3.5" />
                    运行日志（最近 {batchSnapshot.logs.length} 条）
                  </div>
                  <div className="max-h-48 overflow-y-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 p-2.5 font-mono-code text-[11px] space-y-1">
                    {batchSnapshot.logs
                      .slice()
                      .reverse()
                      .map((log, idx) => (
                        <div
                          key={`${log.timestamp}-${idx}`}
                          className={cn(
                            "flex items-start gap-2",
                            log.level === "error"
                              ? "text-[var(--status-danger)]"
                              : log.level === "warn"
                                ? "text-[var(--status-warning)]"
                                : "text-[var(--text-secondary)]",
                          )}
                        >
                          <span className="shrink-0 opacity-60">
                            [{log.stage}]
                          </span>
                          <span className="break-words">{log.message}</span>
                        </div>
                      ))}
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        )}

        <MetricsPickerDialog
          open={metricsPickerOpen}
          onOpenChange={setMetricsPickerOpen}
          catalog={metricCatalog}
          selected={project.selectedMetrics}
          onSave={handleSaveMetrics}
        />
      </div>
    </div>
  );
}

function MiniMetric({
  label,
  value,
  highlight,
}: {
  label: string;
  value: number;
  highlight?: "accent" | "success";
}) {
  return (
    <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 px-3 py-2">
      <div className="text-[11px] text-[var(--text-muted)]">{label}</div>
      <div
        className={cn(
          "mt-0.5 font-mono-code text-base font-semibold",
          highlight === "accent"
            ? "text-[var(--accent-primary)]"
            : highlight === "success"
              ? "text-[var(--status-success)]"
              : "text-[var(--text-primary)]",
        )}
      >
        {value}
      </div>
    </div>
  );
}
