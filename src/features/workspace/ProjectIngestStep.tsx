import * as React from "react";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Download,
  FileUp,
  Globe,
  Loader2,
  Search,
  Sparkles,
  Square,
  Trash2,
  Upload,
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { formatFileSize, formatSourceTypeLabel } from "@/lib/quality";
import { api } from "@/lib/tauri";
import { extractErrorMessage } from "@/lib/utils";
import { useAppStore } from "@/stores/useAppStore";
import { useProjectStore } from "@/stores/useProjectStore";
import type {
  ImportBatchResult,
  InspectedImportFile,
  PubMedDownloadSummary,
  PubMedSearchCountResult,
} from "@/types/ipc";

const LIMIT_PRESETS = [20, 50, 100, 200] as const;

interface QueuedImportFile extends InspectedImportFile {
  selectedSourceType: string;
}

export function ProjectIngestStep() {
  const {
    settings,
    providers,
    openSettingsTab,
    loadDashboardSummary,
  } = useAppStore();
  const {
    projectDetail,
    ingestInitialTab,
    setIngestInitialTab,
    setProjectStep,
    activeDownloads,
    refreshActiveProject,
    clearDownloadProgress,
  } = useProjectStore();
  const { pushToast } = useToast();

  const project = projectDetail?.project ?? null;
  const activeDownload = project ? (activeDownloads[project.id] ?? null) : null;

  // ── PubMed Online Search State ─────────────────────────────────────────
  const [question, setQuestion] = React.useState("");
  const [aiGeneratedQuery, setAiGeneratedQuery] = React.useState<string | null>(
    null,
  );
  const [queryText, setQueryText] = React.useState("");
  const [limit, setLimit] = React.useState<number>(
    settings.defaultDownloadLimit || 20,
  );
  const [generating, setGenerating] = React.useState(false);
  const [counting, setCounting] = React.useState(false);
  const [downloading, setDownloading] = React.useState(false);
  const [countResult, setCountResult] =
    React.useState<PubMedSearchCountResult | null>(null);
  const [highHitConfirmOpen, setHighHitConfirmOpen] = React.useState(false);
  const [downloadSummary, setDownloadSummary] =
    React.useState<PubMedDownloadSummary | null>(null);

  // ── Local Import State ─────────────────────────────────────────────────
  const [queuedFiles, setQueuedFiles] = React.useState<QueuedImportFile[]>([]);
  const [inspectingFiles, setInspectingFiles] = React.useState(false);
  const [importingFiles, setImportingFiles] = React.useState(false);
  const [importResult, setImportResult] =
    React.useState<ImportBatchResult | null>(null);

  // Hydrate project saved queries & default download limit when project changes
  const hydratedProjectIdRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (!project) return;
    if (hydratedProjectIdRef.current === project.id) return;
    hydratedProjectIdRef.current = project.id;
    setQuestion(project.queryQuestion ?? "");
    setAiGeneratedQuery(project.aiGeneratedQuery ?? null);
    setQueryText(project.executedQuery ?? project.aiGeneratedQuery ?? "");
    setLimit(project.downloadLimit || settings.defaultDownloadLimit || 20);
    setCountResult(null);
    setDownloadSummary(null);
    setImportResult(null);
    // P2-7: Clear staged local import files when switching projects
    setQueuedFiles([]);
  }, [project, settings.defaultDownloadLimit]);

  if (!project) {
    return null;
  }

  const queryProvider = providers.find(
    (p) => p.id === settings.queryGenerationSlot?.providerId,
  );
  const querySlotReady = Boolean(
    settings.queryGenerationSlot?.providerId &&
      settings.queryGenerationSlot?.modelId &&
      queryProvider?.isEnabled,
  );

  const handleGenerateQuery = async () => {
    if (!question.trim()) {
      pushToast({ title: "请先输入研究问题或关键词", variant: "error" });
      return;
    }
    setGenerating(true);
    try {
      const res = await api.generatePubMedQuery(question.trim());
      setAiGeneratedQuery(res.query);
      setQueryText(res.query);
      setCountResult(null);
      pushToast({
        title: "已生成 PubMed 检索式",
        description: `使用模型：${res.modelId}`,
        variant: "success",
      });
    } catch (err) {
      pushToast({
        title: "生成检索式失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    } finally {
      setGenerating(false);
    }
  };

  const handleCountHits = async () => {
    const q = queryText.trim();
    if (!q) {
      pushToast({ title: "请先输入或生成 PubMed 检索式", variant: "error" });
      return;
    }
    setCounting(true);
    try {
      const res = await api.searchPubMedCount(q);
      setCountResult(res);
      pushToast({
        title: `PubMed 命中 ${res.hitCount.toLocaleString()} 篇文献`,
        variant: "success",
      });
    } catch (err) {
      pushToast({
        title: "检索命中数失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    } finally {
      setCounting(false);
    }
  };

  const executeDownload = async () => {
    const q = queryText.trim();
    if (!q) {
      pushToast({ title: "检索式不能为空", variant: "error" });
      return;
    }
    setDownloading(true);
    setDownloadSummary(null);
    try {
      const summary = await api.downloadPubMedPapers(project.id, {
        query: q,
        question: question.trim() || undefined,
        aiGeneratedQuery: aiGeneratedQuery ?? undefined,
        limit: Math.max(1, limit || settings.defaultDownloadLimit || 20),
        webEnv: countResult?.webEnv,
        queryKey: countResult?.queryKey,
        hitCount: countResult?.hitCount,
      });
      setDownloadSummary(summary);
      await refreshActiveProject();
      void loadDashboardSummary().catch(() => {});
      pushToast({
        title: summary.cancelled ? "已取消 PubMed 下载" : "PubMed 文献下载完成",
        description: `新增 ${summary.insertedNew} 篇 · 去重合并 ${summary.deduplicatedMerged} 篇 · 复用缓存 ${summary.reusedCache} 篇`,
        variant: summary.cancelled ? "default" : "success",
      });
    } catch (err) {
      pushToast({
        title: "PubMed 下载失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    } finally {
      setDownloading(false);
    }
  };

  const handleStartDownloadClick = () => {
    if (!queryText.trim()) {
      pushToast({ title: "请先输入或生成检索式", variant: "error" });
      return;
    }
    if (countResult && countResult.hitCount > 1000 && limit > 200) {
      setHighHitConfirmOpen(true);
      return;
    }
    void executeDownload();
  };

  const handleCancelDownload = async () => {
    try {
      await api.cancelPubMedDownload(project.id);
      clearDownloadProgress(project.id);
      pushToast({ title: "已发送取消下载指令", variant: "default" });
    } catch (err) {
      pushToast({
        title: "取消失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    }
  };

  const handleChooseFiles = async () => {
    try {
      const paths = await api.chooseImportFiles();
      if (paths.length === 0) return;
      setInspectingFiles(true);
      const inspected = await api.inspectImportFiles(paths);
      setQueuedFiles((prev) => {
        const existing = new Set(prev.map((f) => f.path));
        const additions = inspected
          .filter((f) => !existing.has(f.path))
          .map((f) => ({
            ...f,
            selectedSourceType: f.detectedSourceType || "auto",
          }));
        return [...prev, ...additions];
      });
    } catch (err) {
      pushToast({
        title: "读取文件失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    } finally {
      setInspectingFiles(false);
    }
  };

  const handleRunLocalImport = async () => {
    const valid = queuedFiles.filter((f) => f.supported);
    if (valid.length === 0) {
      pushToast({ title: "请先添加受支持的文献导出文件", variant: "error" });
      return;
    }
    setImportingFiles(true);
    try {
      const res = await api.importLocalFiles(
        project.id,
        valid.map((f) => ({
          path: f.path,
          sourceType: f.selectedSourceType || "auto",
        })),
      );
      // M9: Automatically clear queued files after successful import
      setQueuedFiles([]);
      setImportResult(res);
      await refreshActiveProject();
      void loadDashboardSummary().catch(() => {});
      pushToast({
        title: `导入完成：新增 ${res.insertedNew} 篇`,
        description: `共解析 ${res.totalParsed} 篇 · 跳过重复 ${res.deduplicatedMerged} 篇 · 复用缓存 ${res.reusedCache} 篇`,
        variant: "success",
      });
    } catch (err) {
      pushToast({
        title: "本地文献导入失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    } finally {
      setImportingFiles(false);
    }
  };

  const isRunningDownload =
    downloading || (activeDownload !== null && activeDownload.status === "running");

  const dlPercent =
    activeDownload && activeDownload.target > 0
      ? Math.min(
          100,
          Math.round((activeDownload.fetched / activeDownload.target) * 100),
        )
      : 0;

  return (
    <div className="flex-1 overflow-y-auto px-6 py-5">
      <div className="mx-auto max-w-4xl space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold tracking-tight">
              步骤 1 · 文献采集
            </h2>
            <p className="mt-0.5 text-xs text-[var(--text-muted)]">
              当前目标项目：<strong>{project.name}</strong>（已有{" "}
              {project.paperCount} 篇文献），支持多次追加并自动跨项目去重。
            </p>
          </div>
          {project.paperCount > 0 && (
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setProjectStep("analyze")}
              >
                前往第 2 步配置分析
                <ArrowRight className="h-3.5 w-3.5" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setProjectStep("review")}
              >
                直接看论文表格
              </Button>
            </div>
          )}
        </div>

        <Tabs
          value={ingestInitialTab}
          onValueChange={(v) => setIngestInitialTab(v as "pubmed" | "local")}
        >
          <TabsList>
            <TabsTrigger value="pubmed">
              <Globe className="h-3.5 w-3.5" />
              PubMed 在线检索
            </TabsTrigger>
            <TabsTrigger value="local">
              <FileUp className="h-3.5 w-3.5" />
              本地多格式导入 (6 种)
            </TabsTrigger>
          </TabsList>

          {/* ── PubMed Online Tab ── */}
          <TabsContent value="pubmed" className="space-y-4">
            {/* Global Persistent Download Banner (H5) */}
            {activeDownload && activeDownload.status === "running" && (
              <Card className="border-[var(--accent-primary)]/40 bg-[var(--accent-soft)]/25">
                <CardContent className="space-y-2.5 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs font-medium">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent-primary)]" />
                      <span>{activeDownload.message || "正在从 PubMed 分片下载文献…"}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono-code text-xs font-semibold">
                        {activeDownload.fetched} / {activeDownload.target || "—"}
                      </span>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-7 text-xs"
                        onClick={() => void handleCancelDownload()}
                      >
                        <Square className="h-3 w-3" />
                        取消下载
                      </Button>
                    </div>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-surface)]">
                    <div
                      className="h-full rounded-full bg-[var(--accent-primary)] transition-[width] duration-200"
                      style={{ width: `${dlPercent}%` }}
                    />
                  </div>
                  <div className="flex flex-wrap gap-3 text-[11px] text-[var(--text-muted)]">
                    <span>新增入库 {activeDownload.insertedNew}</span>
                    <span>去重合并 {activeDownload.deduplicatedMerged}</span>
                    <span>缓存复用 {activeDownload.reusedCache}</span>
                  </div>
                </CardContent>
              </Card>
            )}

            <Card>
              <CardHeader>
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <CardTitle>AI 辅助生成 PubMed 检索式（可选）</CardTitle>
                    <CardDescription>
                      用中文或英文描述研究主题，由「检索式生成模型」自动转化为规范布尔检索式。
                    </CardDescription>
                  </div>
                  {!querySlotReady && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => openSettingsTab("models")}
                    >
                      配置检索式模型
                    </Button>
                  )}
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="flex gap-2">
                  <Input
                    value={question}
                    onChange={(e) => setQuestion(e.target.value)}
                    placeholder="例如：肠道菌群对肿瘤 PD-1 免疫治疗疗效影响的近五年临床研究"
                  />
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={generating || !querySlotReady}
                    onClick={() => void handleGenerateQuery()}
                  >
                    {generating ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5" />
                    )}
                    AI 生成检索式
                  </Button>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="ingest-pubmed-query">
                    PubMed 检索式（可直接手写或微调）
                  </Label>
                  <Textarea
                    id="ingest-pubmed-query"
                    className="font-mono-code min-h-[84px] text-xs"
                    value={queryText}
                    onChange={(e) => {
                      setQueryText(e.target.value);
                      setCountResult(null);
                    }}
                    placeholder='("gut microbiota"[Title/Abstract]) AND ("PD-1"[Title/Abstract])'
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Label
                      htmlFor="ingest-pubmed-limit"
                      className="text-xs text-[var(--text-secondary)]"
                    >
                      下载上限
                    </Label>
                    <Input
                      id="ingest-pubmed-limit"
                      type="number"
                      min={1}
                      max={5000}
                      className="h-8 w-24 font-mono-code text-xs"
                      value={limit}
                      onChange={(e) =>
                        setLimit(Math.max(1, Number(e.target.value) || 20))
                      }
                    />
                    <div className="flex items-center gap-1">
                      {LIMIT_PRESETS.map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => setLimit(preset)}
                          className={`rounded border px-2 py-0.5 font-mono-code text-[11px] transition-colors cursor-pointer ${
                            limit === preset
                              ? "border-[var(--accent-primary)] bg-[var(--accent-soft)] text-[var(--accent-soft-text)]"
                              : "border-[var(--border-default)] text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
                          }`}
                        >
                          {preset}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={counting || isRunningDownload || !queryText.trim()}
                      onClick={() => void handleCountHits()}
                    >
                      {counting ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Search className="h-3.5 w-3.5" />
                      )}
                      先查命中数
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      disabled={isRunningDownload || !queryText.trim()}
                      onClick={handleStartDownloadClick}
                    >
                      {isRunningDownload ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Download className="h-3.5 w-3.5" />
                      )}
                      下载到当前项目
                    </Button>
                  </div>
                </div>

                {countResult && (
                  <div className="rounded-md border border-[var(--border-default)] bg-[var(--bg-subtle)]/50 px-3 py-2 text-xs">
                    <div className="flex items-center justify-between">
                      <span>
                        PubMed 共命中{" "}
                        <strong className="font-mono-code text-[var(--accent-primary)]">
                          {countResult.hitCount.toLocaleString()}
                        </strong>{" "}
                        篇文献（本次将拉取前{" "}
                        <strong className="font-mono-code">
                          {Math.min(countResult.hitCount, limit)}
                        </strong>{" "}
                        篇）
                      </span>
                    </div>
                    {countResult.queryTranslation && (
                      <div className="mt-1 truncate font-mono-code text-[10px] text-[var(--text-muted)]">
                        NCBI 解析：{countResult.queryTranslation}
                      </div>
                    )}
                  </div>
                )}

                {downloadSummary && (
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-[var(--status-success)]/35 bg-[var(--status-success-bg)] px-3.5 py-2.5 text-xs">
                    <div className="flex items-center gap-2 text-[var(--status-success)]">
                      <CheckCircle2 className="h-4 w-4 shrink-0" />
                      <span>
                        {downloadSummary.cancelled ? "已停止下载" : "下载完成"}
                        ：拉取 {downloadSummary.fetched} 篇 · 新增{" "}
                        {downloadSummary.insertedNew} 篇 · 重复合并{" "}
                        {downloadSummary.deduplicatedMerged} 篇
                        {downloadSummary.reusedCache > 0
                          ? ` · 自动复用缓存 ${downloadSummary.reusedCache} 篇`
                          : ""}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        className="h-7 text-xs"
                        onClick={() => setProjectStep("analyze")}
                      >
                        前往第 2 步配置分析
                        <ArrowRight className="h-3 w-3" />
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-7 text-xs"
                        onClick={() => setProjectStep("review")}
                      >
                        查看论文表格
                      </Button>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* ── Local Multi-Format Import Tab ── */}
          <TabsContent value="local" className="space-y-4">
            <Card>
              <CardHeader>
                <CardTitle>本地文献文件导入</CardTitle>
                <CardDescription>
                  支持 Web of Science (`.xls`/`.xlsx`/`.txt`)、PubMed MEDLINE (`.nbib`/`.txt`)、ScienceDirect (`.txt`)、RIS (`.ris`)、BibTeX (`.bib`)，支持任意位置直接拖入窗口。
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-subtle)]/40 px-6 py-7 text-center">
                  <Upload className="h-7 w-7 text-[var(--accent-primary)]" />
                  <p className="mt-2 text-xs font-medium">
                    点击选择多个文献文件，或直接将文件拖入窗口任意位置
                  </p>
                  <p className="mt-1 text-[11px] text-[var(--text-muted)]">
                    支持 UTF-8 / UTF-16 LE/BE / GB18030 自动解码与跨项目 DOI/PMID 智能去重
                  </p>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    className="mt-3"
                    disabled={inspectingFiles}
                    onClick={() => void handleChooseFiles()}
                  >
                    {inspectingFiles ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <FileUp className="h-3.5 w-3.5" />
                    )}
                    选择文献文件
                  </Button>
                </div>

                {queuedFiles.length > 0 && (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium">
                        待导入队列（{queuedFiles.length} 个文件）
                      </span>
                      <button
                        type="button"
                        onClick={() => setQueuedFiles([])}
                        className="text-[11px] text-[var(--text-muted)] hover:text-[var(--status-danger)] cursor-pointer"
                      >
                        清空队列
                      </button>
                    </div>

                    <div className="divide-y divide-[var(--border-subtle)] rounded-lg border border-[var(--border-default)]">
                      {queuedFiles.map((file) => (
                        <div
                          key={file.path}
                          className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="truncate font-medium">
                              {file.fileName}
                            </div>
                            <div className="text-[11px] text-[var(--text-muted)]">
                              {formatFileSize(file.sizeBytes)}
                              {file.note ? ` · ${file.note}` : ""}
                            </div>
                          </div>

                          <div className="flex items-center gap-2">
                            {file.supported ? (
                              <Select
                                value={file.selectedSourceType}
                                onValueChange={(v) =>
                                  setQueuedFiles((prev) =>
                                    prev.map((item) =>
                                      item.path === file.path
                                        ? { ...item, selectedSourceType: v }
                                        : item,
                                    ),
                                  )
                                }
                              >
                                <SelectTrigger className="h-7 w-40 text-[11px]">
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectItem value="auto">自动识别</SelectItem>
                                  <SelectItem value="wos">Web of Science</SelectItem>
                                  <SelectItem value="pubmed">PubMed MEDLINE/NBIB</SelectItem>
                                  <SelectItem value="sciencedirect">ScienceDirect</SelectItem>
                                  <SelectItem value="ris">RIS</SelectItem>
                                  <SelectItem value="bibtex">BibTeX</SelectItem>
                                </SelectContent>
                              </Select>
                            ) : (
                              <Badge variant="danger">格式不支持</Badge>
                            )}

                            <button
                              type="button"
                              onClick={() =>
                                setQueuedFiles((prev) =>
                                  prev.filter((item) => item.path !== file.path),
                                )
                              }
                              className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--status-danger)] cursor-pointer"
                              aria-label={`移除 ${file.fileName}`}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>

                    <div className="flex justify-end">
                      <Button
                        type="button"
                        size="sm"
                        disabled={importingFiles}
                        onClick={() => void handleRunLocalImport()}
                      >
                        {importingFiles ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <FileUp className="h-3.5 w-3.5" />
                        )}
                        开始导入到「{project.name}」
                      </Button>
                    </div>
                  </div>
                )}

                {importResult && (
                  <div className="space-y-2 rounded-md border border-[var(--status-success)]/35 bg-[var(--status-success-bg)] p-3.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 font-medium text-[var(--status-success)]">
                        <CheckCircle2 className="h-4 w-4 shrink-0" />
                        <span>
                          导入完成：共解析 {importResult.totalParsed} 篇 · 新增{" "}
                          {importResult.insertedNew} 篇 · 去重合并{" "}
                          {importResult.deduplicatedMerged} 篇
                          {importResult.reusedCache > 0
                            ? ` · 复用缓存 ${importResult.reusedCache} 篇`
                            : ""}
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <Button
                          type="button"
                          size="sm"
                          className="h-7 text-xs"
                          onClick={() => setProjectStep("analyze")}
                        >
                          前往第 2 步配置分析
                          <ArrowRight className="h-3 w-3" />
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-7 text-xs"
                          onClick={() => setProjectStep("review")}
                        >
                          查看论文表格
                        </Button>
                      </div>
                    </div>
                    {importResult.files.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {importResult.files.map((f) => (
                          <Badge key={f.path} variant="outline" className="text-[10px]">
                            {f.fileName}（{formatSourceTypeLabel(f.sourceType)} · {f.parsedCount} 篇）
                          </Badge>
                        ))}
                      </div>
                    )}
                    {importResult.warnings.length > 0 && (
                      <div className="space-y-0.5 text-[11px] text-[var(--status-warning)]">
                        {importResult.warnings.slice(0, 5).map((w, idx) => (
                          <div key={idx}>• {w}</div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>

        {/* High Hit Confirmation Dialog */}
        <Dialog open={highHitConfirmOpen} onOpenChange={setHighHitConfirmOpen}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <div className="flex items-center gap-2 text-[var(--status-warning)]">
                <AlertTriangle className="h-4 w-4" />
                <DialogTitle>命中篇数较多，确认下载范围</DialogTitle>
              </div>
              <DialogDescription>
                该检索式命中 {countResult?.hitCount.toLocaleString()} 篇文献，当前设定下载前{" "}
                {limit} 篇。确认后将按批安全限速拉取，随时可点击取消。
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setHighHitConfirmOpen(false)}
              >
                调整检索式
              </Button>
              <Button
                type="button"
                onClick={() => {
                  setHighHitConfirmOpen(false);
                  void executeDownload();
                }}
              >
                确认下载前 {limit} 篇
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </div>
  );
}
