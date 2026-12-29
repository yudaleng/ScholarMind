import * as React from "react";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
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
import { cn, extractErrorMessage } from "@/lib/utils";
import { useAppStore } from "@/stores/useAppStore";
import { useProjectStore } from "@/stores/useProjectStore";
import type {
  ImportBatchResult,
  InspectedImportFile,
  PubMedDownloadSummary,
  PubMedSearchCountResult,
} from "@/types/ipc";

const NEW_PROJECT_VALUE = "__create_new__";
const LIMIT_PRESETS = [20, 50, 100, 200] as const;

interface QueuedImportFile extends InspectedImportFile {
  selectedSourceType: string;
}

export function SearchImportPage() {
  const { t } = useTranslation();
  const [activeTab, setActiveTab] = React.useState<"pubmed" | "local">("pubmed");

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <div>
        <h1 className="text-lg font-semibold tracking-tight">
          {t("searchImport.title")}
        </h1>
        <p className="mt-0.5 text-xs text-[var(--text-muted)]">
          {t("searchImport.subtitle")}
        </p>
      </div>

      <Tabs
        value={activeTab}
        onValueChange={(v) => setActiveTab(v as "pubmed" | "local")}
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

        <TabsContent value="pubmed">
          <PubMedOnlineTab />
        </TabsContent>
        <TabsContent value="local">
          <LocalImportTab />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function PubMedOnlineTab() {
  const { settings, providers, templates, openSettingsTab, setActiveSection } =
    useAppStore();
  const {
    projects,
    activeProjectId,
    downloadProgress,
    createProject,
    loadProjects,
    selectProject,
    setDownloadProgress,
  } = useProjectStore();
  const { pushToast } = useToast();

  const [queryMode, setQueryMode] = React.useState<"ai" | "manual">("ai");
  const [question, setQuestion] = React.useState("");
  const [aiGeneratedQuery, setAiGeneratedQuery] = React.useState<string | null>(
    null,
  );
  const [queryText, setQueryText] = React.useState("");
  const [generating, setGenerating] = React.useState(false);

  const [searching, setSearching] = React.useState(false);
  const [searchResult, setSearchResult] =
    React.useState<PubMedSearchCountResult | null>(null);
  const [showTranslation, setShowTranslation] = React.useState(false);

  const [downloadLimit, setDownloadLimit] = React.useState<number>(
    settings.defaultDownloadLimit || 20,
  );
  const [targetProjectMode, setTargetProjectMode] = React.useState<string>(
    activeProjectId ?? NEW_PROJECT_VALUE,
  );
  const [newProjectName, setNewProjectName] = React.useState("");

  // P2-6: Auto-fallback target project if the selected project is deleted from sidebar
  React.useEffect(() => {
    if (
      targetProjectMode !== NEW_PROJECT_VALUE &&
      !projects.some((p) => p.id === targetProjectMode)
    ) {
      setTargetProjectMode(activeProjectId ?? NEW_PROJECT_VALUE);
    }
  }, [projects, activeProjectId, targetProjectMode]);

  const [downloadingProjectId, setDownloadingProjectId] = React.useState<
    string | null
  >(null);
  const [downloadSummary, setDownloadSummary] =
    React.useState<PubMedDownloadSummary | null>(null);
  const [highLimitConfirmOpen, setHighLimitConfirmOpen] = React.useState(false);

  const queryProvider = providers.find(
    (p) => p.id === settings.queryGenerationSlot?.providerId,
  );

  const handleGenerateQuery = async () => {
    if (!question.trim()) {
      pushToast({ title: "请先输入自然语言研究问题", variant: "error" });
      return;
    }
    setGenerating(true);
    try {
      const res = await api.generatePubMedQuery(question);
      setAiGeneratedQuery(res.query);
      setQueryText(res.query);
      setSearchResult(null);
      pushToast({
        title: "已生成 PubMed 检索式",
        description: res.thinkingProtected
          ? `${res.modelId} · 已自动启用 Thinking 保护`
          : res.modelId,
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

  const handleSearchCount = async () => {
    if (!queryText.trim()) {
      pushToast({ title: "请先填写 PubMed 检索式", variant: "error" });
      return;
    }
    setSearching(true);
    setDownloadSummary(null);
    try {
      const res = await api.searchPubMedCount(queryText);
      setSearchResult(res);
      pushToast({
        title: `PubMed 命中 ${res.hitCount.toLocaleString()} 篇文献`,
        variant: "success",
      });
    } catch (err) {
      pushToast({
        title: "查询 PubMed 命中数失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    } finally {
      setSearching(false);
    }
  };

  const triggerDownload = async () => {
    if (!queryText.trim()) {
      pushToast({ title: "请先填写或生成 PubMed 检索式", variant: "error" });
      return;
    }
    if (!settings.pubmedEmail.trim()) {
      pushToast({
        title: "尚未配置 PubMed 联系邮箱",
        description: "请先前往「设置 → PubMed & EasyScholar」填写联系邮箱。",
        variant: "error",
      });
      return;
    }

    setDownloadSummary(null);
    let projectId = targetProjectMode;
    try {
      if (projectId === NEW_PROJECT_VALUE) {
        const autoName =
          newProjectName.trim() ||
          question.trim().slice(0, 28) ||
          `PubMed 检索 ${new Date().toISOString().slice(0, 10)}`;
        const created = await createProject({
          name: autoName,
          sourceMode: "pubmed_online",
          templateId: templates[0]?.id,
          downloadLimit,
        });
        projectId = created.id;
        setTargetProjectMode(created.id);
      }

      setDownloadingProjectId(projectId);
      setDownloadProgress({
        projectId,
        fetched: 0,
        target: searchResult
          ? Math.min(downloadLimit, searchResult.hitCount)
          : downloadLimit,
        insertedNew: 0,
        deduplicatedMerged: 0,
        reusedCache: 0,
        status: "running",
        message: "正在连接 NCBI 并启动分片拉取…",
      });

      const summary = await api.downloadPubMedPapers(projectId, {
        query: queryText.trim(),
        question: question.trim() || undefined,
        aiGeneratedQuery: aiGeneratedQuery ?? undefined,
        limit: downloadLimit,
        webEnv: searchResult?.webEnv || undefined,
        queryKey: searchResult?.queryKey || undefined,
        hitCount: searchResult?.hitCount,
      });

      setDownloadSummary(summary);
      await loadProjects();
      await selectProject(projectId);
      pushToast({
        title: summary.cancelled ? "下载已取消" : "PubMed 文献下载完成",
        description: summary.message,
        variant: summary.cancelled ? "default" : "success",
      });
    } catch (err) {
      pushToast({
        title: "PubMed 下载失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    } finally {
      setDownloadingProjectId(null);
    }
  };

  const handleStartClick = () => {
    if (downloadLimit > 500) {
      setHighLimitConfirmOpen(true);
    } else {
      void triggerDownload();
    }
  };

  const handleCancelDownload = async () => {
    if (!downloadingProjectId) return;
    try {
      await api.cancelPubMedDownload(downloadingProjectId);
      pushToast({
        title: "正在取消下载，已入库批次将被完整保留…",
        variant: "default",
      });
    } catch (err) {
      pushToast({
        title: "取消失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    }
  };

  const isRunning = downloadingProjectId !== null;
  const pct =
    downloadProgress && downloadProgress.target > 0
      ? Math.min(
          100,
          Math.round((downloadProgress.fetched / downloadProgress.target) * 100),
        )
      : 0;

  return (
    <div className="space-y-4">
      {/* Status Banner for Email & Query Model */}
      {(!settings.pubmedEmail || !settings.queryGenerationSlot) && (
        <Card className="border-[var(--status-warning)]/40 bg-[var(--status-warning-bg)]">
          <CardContent className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs text-[var(--status-warning)]">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>
                {!settings.pubmedEmail
                  ? "使用 PubMed 在线检索前请先填写 NCBI 联系邮箱。"
                  : "尚未指定「检索式生成模型」槽位（可切换至手写模式，或在设置中绑定模型）。"}
              </span>
            </div>
            <Button
              size="sm"
              variant="secondary"
              onClick={() =>
                openSettingsTab(
                  !settings.pubmedEmail ? "datasources" : "slots",
                )
              }
            >
              前往设置
            </Button>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 space-y-0">
          <div>
            <CardTitle>步骤 1 · 构建 PubMed 检索式</CardTitle>
            <CardDescription className="mt-0.5">
              支持自然语言经检索式生成模型转换，也可直接手写或微调 PubMed 布尔检索式。
            </CardDescription>
          </div>
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant={queryMode === "ai" ? "default" : "outline"}
              onClick={() => setQueryMode("ai")}
            >
              <Sparkles className="h-3.5 w-3.5" />
              AI 生成
            </Button>
            <Button
              type="button"
              size="sm"
              variant={queryMode === "manual" ? "default" : "outline"}
              onClick={() => setQueryMode("manual")}
            >
              手写检索式
            </Button>
          </div>
        </CardHeader>

        <CardContent className="space-y-4">
          {queryMode === "ai" && (
            <div className="space-y-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Label htmlFor="pubmed-question">自然语言研究问题</Label>
                <button
                  type="button"
                  onClick={() => openSettingsTab("slots")}
                  className="font-mono-code text-[11px] text-[var(--accent-primary)] hover:underline cursor-pointer"
                >
                  {settings.queryGenerationSlot
                    ? `检索式模型：${queryProvider?.name ?? ""} / ${settings.queryGenerationSlot.modelId}`
                    : "未配置检索式模型（点击去设置）"}
                </button>
              </div>
              <div className="flex gap-2">
                <Input
                  id="pubmed-question"
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                  placeholder="例如：近五年肠道菌群调节免疫检查点抑制剂疗效的临床研究"
                />
                <Button
                  type="button"
                  variant="secondary"
                  disabled={generating || !question.trim()}
                  onClick={() => void handleGenerateQuery()}
                >
                  {generating ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" />
                  )}
                  生成检索式
                </Button>
              </div>
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="pubmed-query-box">PubMed Boolean 检索式（可自由编辑）</Label>
            <Textarea
              id="pubmed-query-box"
              className="font-mono-code min-h-[84px] text-xs"
              value={queryText}
              onChange={(e) => {
                setQueryText(e.target.value);
                setSearchResult(null);
              }}
              placeholder='例如：("gut microbiota"[Title/Abstract] OR "Gastrointestinal Microbiome"[MeSH Terms]) AND "immune checkpoint inhibitors"[Title/Abstract]'
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <Button
              type="button"
              variant="secondary"
              disabled={searching || !queryText.trim()}
              onClick={() => void handleSearchCount()}
            >
              {searching ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Search className="h-3.5 w-3.5" />
              )}
              查询精确命中数 (esearch POST)
            </Button>

            {searchResult && (
              <div className="flex items-center gap-2">
                <Badge variant="success">
                  命中 {searchResult.hitCount.toLocaleString()} 篇文献
                </Badge>
                {searchResult.queryTranslation && (
                  <button
                    type="button"
                    onClick={() => setShowTranslation((v) => !v)}
                    className="inline-flex items-center gap-1 text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    NCBI 翻译检索式
                    {showTranslation ? (
                      <ChevronUp className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5" />
                    )}
                  </button>
                )}
              </div>
            )}
          </div>

          {searchResult && showTranslation && searchResult.queryTranslation && (
            <pre className="font-mono-code overflow-auto whitespace-pre-wrap rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-2.5 text-[11px] text-[var(--text-secondary)]">
              {searchResult.queryTranslation}
            </pre>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>步骤 2 · 设置下载上限与目标项目</CardTitle>
          <CardDescription>
            默认拉取 20 篇（可随时修改）；每 80 篇分片在单个 SQLite 事务内自动完成三层去重并支持随时取消。
          </CardDescription>
        </CardHeader>

        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="download-limit-input">下载篇数上限（默认 20）</Label>
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  id="download-limit-input"
                  type="number"
                  min={1}
                  max={5000}
                  value={downloadLimit}
                  onChange={(e) =>
                    setDownloadLimit(Math.max(1, Number(e.target.value) || 20))
                  }
                  className="w-28"
                />
                {LIMIT_PRESETS.map((preset) => (
                  <Button
                    key={preset}
                    type="button"
                    size="sm"
                    variant={downloadLimit === preset ? "soft" : "outline"}
                    onClick={() => setDownloadLimit(preset)}
                  >
                    {preset} 篇
                  </Button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <Label>写入目标项目</Label>
              <Select
                value={targetProjectMode}
                onValueChange={setTargetProjectMode}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NEW_PROJECT_VALUE}>
                    + 新建独立项目
                  </SelectItem>
                  {projects.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      追加到：{p.name} ({p.paperCount} 篇)
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {targetProjectMode === NEW_PROJECT_VALUE && (
                <Input
                  value={newProjectName}
                  onChange={(e) => setNewProjectName(e.target.value)}
                  placeholder="新项目名称（留空则按问题/日期自动命名）"
                  className="mt-2"
                />
              )}
            </div>
          </div>

          {/* Live Download Progress */}
          {downloadProgress && isRunning && (
            <div className="space-y-2 rounded-lg border border-[var(--accent-primary)]/30 bg-[var(--accent-soft)]/40 p-3.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-[var(--text-primary)]">
                  {downloadProgress.message}
                </span>
                <span className="font-mono-code font-semibold">
                  {downloadProgress.fetched} / {downloadProgress.target} ({pct}%)
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--border-default)]">
                <div
                  className="h-full rounded-full bg-[var(--accent-primary)] transition-[width] duration-200"
                  style={{ width: `${pct}%` }}
                />
              </div>
              <div className="flex flex-wrap gap-3 text-[11px] text-[var(--text-muted)]">
                <span>新增：{downloadProgress.insertedNew}</span>
                <span>去重合并：{downloadProgress.deduplicatedMerged}</span>
                <span>跨项目复用缓存：{downloadProgress.reusedCache}</span>
              </div>
            </div>
          )}

          {downloadSummary && !isRunning && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--status-success)]/30 bg-[var(--status-success-bg)] px-3.5 py-2.5 text-xs text-[var(--status-success)]">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>{downloadSummary.message}</span>
              </div>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => setActiveSection("workspace")}
              >
                前往项目工作区
                <ArrowRight className="h-3.5 w-3.5" />
              </Button>
            </div>
          )}

          <div className="flex items-center justify-end gap-2">
            {isRunning ? (
              <Button
                type="button"
                variant="destructive"
                onClick={() => void handleCancelDownload()}
              >
                <Square className="h-3.5 w-3.5" />
                取消下载（保留已入库）
              </Button>
            ) : (
              <Button
                type="button"
                disabled={!queryText.trim()}
                onClick={handleStartClick}
              >
                <Download className="h-4 w-4" />
                开始分片下载（上限 {downloadLimit} 篇）
              </Button>
            )}
          </div>
        </CardContent>
      </Card>

      <Dialog
        open={highLimitConfirmOpen}
        onOpenChange={setHighLimitConfirmOpen}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>确认下载较大规模文献？</DialogTitle>
            <DialogDescription>
              您设置了下载上限为 {downloadLimit} 篇。PubMed 将按 80 篇/批次遵守 NCBI 限速顺序拉取，耗时相对较长（过程中可随时一键取消）。确认继续吗？
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setHighLimitConfirmOpen(false)}
            >
              返回调整
            </Button>
            <Button
              onClick={() => {
                setHighLimitConfirmOpen(false);
                void triggerDownload();
              }}
            >
              确认开始下载
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function LocalImportTab() {
  const { templates, setActiveSection } = useAppStore();
  const { projects, activeProjectId, createProject, loadProjects, selectProject } =
    useProjectStore();
  const { pushToast } = useToast();

  const [queuedFiles, setQueuedFiles] = React.useState<QueuedImportFile[]>([]);
  const [dragHover, setDragHover] = React.useState(false);
  const [targetProjectMode, setTargetProjectMode] = React.useState<string>(
    activeProjectId ?? NEW_PROJECT_VALUE,
  );
  const [newProjectName, setNewProjectName] = React.useState("");
  const [importing, setImporting] = React.useState(false);

  React.useEffect(() => {
    if (
      targetProjectMode !== NEW_PROJECT_VALUE &&
      !projects.some((p) => p.id === targetProjectMode)
    ) {
      setTargetProjectMode(activeProjectId ?? NEW_PROJECT_VALUE);
    }
  }, [projects, activeProjectId, targetProjectMode]);
  const [importResult, setImportResult] =
    React.useState<ImportBatchResult | null>(null);

  const inspectAndEnqueue = React.useCallback(
    async (paths: string[]) => {
      if (paths.length === 0) return;
      try {
        const inspected = await api.inspectImportFiles(paths);
        setQueuedFiles((prev) => {
          const existing = new Set(prev.map((f) => f.path));
          const additions: QueuedImportFile[] = inspected
            .filter((item) => !existing.has(item.path))
            .map((item) => ({
              ...item,
              selectedSourceType: item.supported
                ? item.detectedSourceType
                : "pubmed",
            }));
          return [...prev, ...additions];
        });
      } catch (err) {
        pushToast({
          title: "识别文件失败",
          description: extractErrorMessage(err),
          variant: "error",
        });
      }
    },
    [pushToast],
  );

  // Listen for native Tauri drag-and-drop events (P1-6: disposed guard prevents StrictMode listener leaks)
  React.useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void api
      .onWindowFileDrop((paths, type) => {
        if (type === "enter" || type === "over") {
          setDragHover(true);
        } else if (type === "leave") {
          setDragHover(false);
        } else if (type === "drop") {
          setDragHover(false);
          void inspectAndEnqueue(paths);
        }
      })
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlisten = fn;
        }
      });
    return () => {
      disposed = true;
      if (unlisten) unlisten();
    };
  }, [inspectAndEnqueue]);

  const handleChooseFiles = async () => {
    const paths = await api.chooseImportFiles();
    await inspectAndEnqueue(paths);
  };

  const handleChangeSource = (path: string, nextSource: string) => {
    setQueuedFiles((prev) =>
      prev.map((item) =>
        item.path === path ? { ...item, selectedSourceType: nextSource } : item,
      ),
    );
  };

  const handleRemoveFile = (path: string) => {
    setQueuedFiles((prev) => prev.filter((item) => item.path !== path));
  };

  const handleRunImport = async () => {
    const validFiles = queuedFiles.filter((f) => f.supported);
    if (validFiles.length === 0) {
      pushToast({ title: "请先添加至少一个受支持的文献文件", variant: "error" });
      return;
    }

    setImporting(true);
    setImportResult(null);
    try {
      let projectId = targetProjectMode;
      if (projectId === NEW_PROJECT_VALUE) {
        const defaultName =
          newProjectName.trim() ||
          `本地导入 ${new Date().toISOString().slice(0, 10)}`;
        const created = await createProject({
          name: defaultName,
          sourceMode: "local_import",
          templateId: templates[0]?.id,
          downloadLimit: 20,
        });
        projectId = created.id;
        setTargetProjectMode(created.id);
      }

      const result = await api.importLocalFiles(
        projectId,
        validFiles.map((f) => ({
          path: f.path,
          sourceType: f.selectedSourceType,
        })),
      );
      setImportResult(result);
      await loadProjects();
      await selectProject(projectId);
      pushToast({
        title: `导入完成：解析 ${result.totalParsed} 篇`,
        description: `新增 ${result.insertedNew} · 去重合并 ${result.deduplicatedMerged} · 复用缓存 ${result.reusedCache}`,
        variant: "success",
      });
    } catch (err) {
      pushToast({
        title: "批量导入失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>拖拽或选择多源文献导出文件</CardTitle>
          <CardDescription>
            支持 Web of Science (.xls/.xlsx)、PubMed (.txt/.nbib)、ScienceDirect (.txt)、RIS (.ris) 与 BibTeX (.bib)，自动剥离 BOM、兼容 Windows CRLF 并按三层去重智能合并。
          </CardDescription>
        </CardHeader>

        <CardContent className="space-y-4">
          {/* Dropzone */}
          <div
            onClick={() => void handleChooseFiles()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                void handleChooseFiles();
              }
            }}
            className={cn(
              "flex flex-col items-center justify-center rounded-lg border-2 border-dashed px-6 py-8 text-center transition-colors cursor-pointer",
              dragHover
                ? "border-[var(--accent-primary)] bg-[var(--accent-soft)]/60"
                : "border-[var(--border-strong)] bg-[var(--bg-subtle)]/40 hover:border-[var(--accent-primary)]/70",
            )}
          >
            <Upload className="h-7 w-7 text-[var(--accent-primary)]" />
            <p className="mt-2.5 text-xs font-medium text-[var(--text-primary)]">
              将文献文件拖放到此处，或点击选择多个文件
            </p>
            <p className="font-mono-code mt-1 text-[11px] text-[var(--text-muted)]">
              .xls · .xlsx · .txt · .nbib · .ris · .bib
            </p>
          </div>

          {/* Queued files list */}
          {queuedFiles.length > 0 && (
            <div className="divide-y divide-[var(--border-subtle)] rounded-lg border border-[var(--border-default)]">
              {queuedFiles.map((file) => (
                <div
                  key={file.path}
                  className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-xs font-medium">
                        {file.fileName}
                      </span>
                      <span className="font-mono-code text-[10px] text-[var(--text-muted)]">
                        {formatFileSize(file.sizeBytes)}
                      </span>
                      {!file.supported && (
                        <Badge variant="danger">不支持</Badge>
                      )}
                    </div>
                    {file.note && (
                      <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                        {file.note}
                      </p>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    {file.supported && (
                      <div className="w-40">
                        <Select
                          value={file.selectedSourceType}
                          onValueChange={(v) =>
                            handleChangeSource(file.path, v)
                          }
                        >
                          <SelectTrigger className="h-7 text-xs">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="wos">Web of Science</SelectItem>
                            <SelectItem value="pubmed">PubMed (.txt/.nbib)</SelectItem>
                            <SelectItem value="sciencedirect">ScienceDirect (.txt)</SelectItem>
                            <SelectItem value="ris">RIS (.ris)</SelectItem>
                            <SelectItem value="bibtex">BibTeX (.bib)</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    )}
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 text-[var(--text-muted)] hover:text-[var(--status-danger)]"
                      onClick={() => handleRemoveFile(file.path)}
                      aria-label={`移除文件 ${file.fileName}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Target Project & Submit */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label>导入目标项目</Label>
              <Select
                value={targetProjectMode}
                onValueChange={setTargetProjectMode}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NEW_PROJECT_VALUE}>
                    + 新建独立项目
                  </SelectItem>
                  {projects.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      追加到：{p.name} ({p.paperCount} 篇)
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {targetProjectMode === NEW_PROJECT_VALUE && (
              <div className="space-y-1.5">
                <Label htmlFor="import-new-proj-name">新项目名称（可选）</Label>
                <Input
                  id="import-new-proj-name"
                  value={newProjectName}
                  onChange={(e) => setNewProjectName(e.target.value)}
                  placeholder="留空按当前日期自动命名"
                />
              </div>
            )}
          </div>

          <div className="flex justify-end">
            <Button
              type="button"
              disabled={importing || queuedFiles.every((f) => !f.supported)}
              onClick={() => void handleRunImport()}
            >
              {importing ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <FileUp className="h-4 w-4" />
              )}
              {importing ? "正在解析并去重入库…" : "开始导入并三层去重"}
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Import Result Summary */}
      {importResult && (
        <Card className="border-[var(--status-success)]/40">
          <CardHeader className="flex-row items-center justify-between space-y-0 pb-3">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-[var(--status-success)]" />
              <CardTitle>批量导入完成汇总</CardTitle>
            </div>
            <Button
              size="sm"
              onClick={() => setActiveSection("workspace")}
            >
              前往项目工作区体检
              <ArrowRight className="h-3.5 w-3.5" />
            </Button>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <StatBox label="总解析篇数" value={importResult.totalParsed} />
              <StatBox label="新增入库" value={importResult.insertedNew} />
              <StatBox
                label="去重合并"
                value={importResult.deduplicatedMerged}
              />
              <StatBox
                label="跨项目命中缓存"
                value={importResult.reusedCache}
              />
            </div>

            <div className="space-y-1 text-xs">
              {importResult.files.map((f) => (
                <div
                  key={f.path}
                  className="flex items-center justify-between rounded bg-[var(--bg-subtle)]/60 px-3 py-1.5"
                >
                  <span className="truncate font-medium">{f.fileName}</span>
                  <div className="flex items-center gap-2">
                    <Badge variant="outline">
                      {formatSourceTypeLabel(f.sourceType)}
                    </Badge>
                    <span>{f.parsedCount} 篇</span>
                  </div>
                </div>
              ))}
            </div>

            {importResult.warnings.length > 0 && (
              <div className="rounded-md border border-[var(--status-warning)]/30 bg-[var(--status-warning-bg)] p-3 text-xs text-[var(--status-warning)]">
                <div className="font-medium">解析提示 / 告警：</div>
                <ul className="mt-1 list-disc space-y-0.5 pl-4">
                  {importResult.warnings.map((w, idx) => (
                    <li key={idx}>{w}</li>
                  ))}
                </ul>
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function StatBox({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 px-3 py-2">
      <div className="text-[11px] text-[var(--text-muted)]">{label}</div>
      <div className="mt-0.5 text-base font-semibold">{value}</div>
    </div>
  );
}
