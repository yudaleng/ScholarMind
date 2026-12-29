import * as React from "react";
import {
  ArrowDown,
  ArrowUp,
  Check,
  Copy,
  Download,
  FileCode2,
  Plus,
  Save,
  Sparkles,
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
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { buildTemplateSystemPrompt } from "@/lib/prompt";
import { api } from "@/lib/tauri";
import { moveFieldItem, validateTemplateDraft } from "@/lib/templateValidation";
import { cn, extractErrorMessage } from "@/lib/utils";
import { useAppStore } from "@/stores/useAppStore";
import { useProjectStore } from "@/stores/useProjectStore";
import type { ProjectSummaryDto, TemplateDto, TemplateField } from "@/types/ipc";

function emptyField(index: number): TemplateField {
  return {
    key: `field_${index}`,
    label: `自定义字段 ${index}`,
    description: "请说明需要从文献中提取的具体内容",
    dataType: "text",
    required: true,
  };
}

export function TemplatesPage() {
  const { t } = useTranslation();
  const { templates, settings, refreshTemplates } = useAppStore();
  const { projects, updateProject } = useProjectStore();
  const { pushToast } = useToast();

  const [selectedId, setSelectedId] = React.useState<string>(
    () => templates[0]?.id ?? "",
  );
  const [creatingNew, setCreatingNew] = React.useState(false);

  // Editor state
  const [name, setName] = React.useState("");
  const [description, setDescription] = React.useState("");
  const [outputLanguage, setOutputLanguage] = React.useState("zh-CN");
  const [customInstructions, setCustomInstructions] = React.useState("");
  const [fields, setFields] = React.useState<TemplateField[]>([]);

  const [saving, setSaving] = React.useState(false);
  const [copied, setCopied] = React.useState(false);
  const [previewWithTranslation, setPreviewWithTranslation] = React.useState(
    settings.includeTranslationInAnalysis ?? true,
  );
  const [backendPromptPreview, setBackendPromptPreview] = React.useState<
    string | null
  >(null);
  const [upgradePromptState, setUpgradePromptState] = React.useState<{
    newTemplate: TemplateDto;
    boundProjects: ProjectSummaryDto[];
  } | null>(null);
  const [upgradingProjects, setUpgradingProjects] = React.useState(false);
  const [importDialogOpen, setImportDialogOpen] = React.useState(false);
  const [importJsonText, setImportJsonText] = React.useState("");
  const [exportJsonModal, setExportJsonModal] = React.useState<string | null>(
    null,
  );
  const [deleteConfirmOpen, setDeleteConfirmOpen] = React.useState(false);

  React.useEffect(() => {
    if (!creatingNew && (!selectedId || !templates.some((x) => x.id === selectedId))) {
      setSelectedId(templates[0]?.id ?? "");
    }
  }, [templates, selectedId, creatingNew]);

  const activeTemplate: TemplateDto | null = creatingNew
    ? null
    : templates.find((item) => item.id === selectedId) ?? templates[0] ?? null;

  const isReadOnly = !creatingNew && Boolean(activeTemplate?.isBuiltin);

  // Sync editor fields when selection changes
  React.useEffect(() => {
    if (creatingNew) return;
    if (activeTemplate) {
      setName(activeTemplate.name);
      setDescription(activeTemplate.description);
      setOutputLanguage(activeTemplate.outputLanguage);
      setCustomInstructions(activeTemplate.customInstructions ?? "");
      setFields(activeTemplate.fields.map((f) => ({ ...f })));
    }
  }, [activeTemplate, creatingNew]);

  const previewTemplateObj: TemplateDto = React.useMemo(
    () => ({
      id: activeTemplate?.id ?? "draft",
      slug: activeTemplate?.slug ?? "custom-draft",
      name: name.trim() || "未命名模板",
      version: activeTemplate?.version ?? 1,
      isBuiltin: isReadOnly,
      description,
      outputLanguage,
      fields,
      customInstructions: customInstructions.trim() || null,
      createdAt: 0,
      updatedAt: 0,
    }),
    [
      activeTemplate,
      name,
      isReadOnly,
      description,
      outputLanguage,
      fields,
      customInstructions,
    ],
  );

  const fallbackSystemPrompt = React.useMemo(
    () => buildTemplateSystemPrompt(previewTemplateObj),
    [previewTemplateObj],
  );

  // M7: Fetch live System Prompt preview directly from backend so it matches LLM payload 100%
  const previewSeqRef = React.useRef(0);
  React.useEffect(() => {
    if (fields.length === 0) {
      setBackendPromptPreview(null);
      return;
    }
    const seq = ++previewSeqRef.current;
    const timer = window.setTimeout(() => {
      void api
        .previewTemplatePrompt(
          {
            id: creatingNew ? undefined : activeTemplate?.id,
            name: name.trim() || "未命名模板",
            description: description.trim(),
            outputLanguage,
            fields,
            customInstructions: customInstructions.trim() || null,
          },
          undefined,
          previewWithTranslation,
        )
        .then((res) => {
          if (seq === previewSeqRef.current && res?.systemPrompt) {
            setBackendPromptPreview(res.systemPrompt);
          }
        })
        .catch(() => {
          if (seq === previewSeqRef.current) {
            setBackendPromptPreview(null);
          }
        });
    }, 180);
    return () => window.clearTimeout(timer);
  }, [
    activeTemplate?.id,
    creatingNew,
    customInstructions,
    description,
    fields,
    name,
    outputLanguage,
    previewWithTranslation,
  ]);

  const systemPrompt = backendPromptPreview ?? fallbackSystemPrompt;

  const startCreateNew = () => {
    setCreatingNew(true);
    setName("新自定义科研模板");
    setDescription("面向特定课题的结构化提取字段模板");
    setOutputLanguage("zh-CN");
    setCustomInstructions("若摘要未报告某项数值，请严格返回 null，切勿猜测。");
    setFields([
      {
        key: "research_question",
        label: "研究问题",
        description: "文献试图解决的核心科学问题",
        dataType: "text",
        required: true,
      },
      {
        key: "key_findings",
        label: "核心发现",
        description: "主要定量结果与核心结论",
        dataType: "text",
        required: true,
      },
    ]);
  };

  const handleSaveCustom = async () => {
    const check = validateTemplateDraft(name, fields);
    if (!check.valid) {
      pushToast({
        title: "模板校验未通过",
        description: check.errors[0],
        variant: "error",
      });
      return;
    }

    setSaving(true);
    try {
      const prevId = activeTemplate?.id ?? null;
      const prevVersion = activeTemplate?.version ?? 1;
      const saved = await api.saveTemplate({
        id: creatingNew ? undefined : activeTemplate?.id,
        name: name.trim(),
        description: description.trim(),
        outputLanguage,
        fields,
        customInstructions: customInstructions.trim() || null,
      });
      await refreshTemplates();
      setCreatingNew(false);
      setSelectedId(saved.id);
      const bumpedVersion = !creatingNew && saved.version > prevVersion;
      pushToast({
        title: bumpedVersion
          ? `已保存为新版本 v${saved.version}`
          : `模板已保存：${saved.name}`,
        description: bumpedVersion
          ? "原版本已被项目/分析记录引用，已自动冻结旧版并生成新版快照。"
          : undefined,
        variant: "success",
      });
      if (bumpedVersion && prevId) {
        const affected = projects.filter((p) => p.templateId === prevId);
        if (affected.length > 0) {
          setUpgradePromptState({
            newTemplate: saved,
            boundProjects: affected,
          });
        }
      }
    } catch (err) {
      pushToast({
        title: "保存模板失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    } finally {
      setSaving(false);
    }
  };

  const handleDuplicate = async (tpl: TemplateDto) => {
    try {
      const dup = await api.duplicateTemplate(tpl.id, `${tpl.name}（自定义）`);
      await refreshTemplates();
      setCreatingNew(false);
      setSelectedId(dup.id);
      pushToast({
        title: `已派生自定义模板：${dup.name}`,
        description: "现在可以自由增删或调整提取字段。",
        variant: "success",
      });
    } catch (err) {
      pushToast({
        title: "复制模板失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    }
  };

  const handleDeleteCustom = async () => {
    if (!activeTemplate || activeTemplate.isBuiltin) return;
    try {
      await api.deleteTemplate(activeTemplate.id);
      const nextList = await refreshTemplates();
      setDeleteConfirmOpen(false);
      setSelectedId(nextList[0]?.id ?? "");
      pushToast({
        title: `已删除自定义模板：${activeTemplate.name}`,
        variant: "default",
      });
    } catch (err) {
      pushToast({
        title: "删除模板失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    }
  };

  const handleExportJson = async (tpl: TemplateDto) => {
    try {
      const jsonText = await api.exportTemplateJson(tpl.id);
      setExportJsonModal(jsonText);
    } catch (err) {
      pushToast({
        title: "导出模板 JSON 失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    }
  };

  const handleImportJson = async () => {
    if (!importJsonText.trim()) return;
    try {
      const imported = await api.importTemplateJson(importJsonText);
      await refreshTemplates();
      setImportDialogOpen(false);
      setImportJsonText("");
      setCreatingNew(false);
      setSelectedId(imported.id);
      pushToast({
        title: `已导入模板：${imported.name}`,
        variant: "success",
      });
    } catch (err) {
      pushToast({
        title: "导入模板失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    }
  };

  const handleCopyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(systemPrompt);
      setCopied(true);
      pushToast({ title: t("templates.copied"), variant: "success" });
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      pushToast({ title: "复制失败，请手动复制", variant: "error" });
    }
  };

  const updateField = (idx: number, patch: Partial<TemplateField>) => {
    setFields((prev) =>
      prev.map((f, i) => (i === idx ? { ...f, ...patch } : f)),
    );
  };

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight">
            {t("templates.title")}
          </h1>
          <p className="mt-0.5 text-xs text-[var(--text-muted)]">
            可视化配置多字段 JSON 科研提取模板，支持版本冻结保护、课题组 JSON 分享与实时 System Prompt 预览。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setImportDialogOpen(true)}
          >
            <Upload className="h-3.5 w-3.5" />
            导入 JSON
          </Button>
          <Button type="button" size="sm" onClick={startCreateNew}>
            <Plus className="h-3.5 w-3.5" />
            新建自定义模板
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[280px_minmax(0,1fr)]">
        {/* Template Roster */}
        <div className="space-y-2">
          {templates.map((tpl) => {
            const active = !creatingNew && tpl.id === activeTemplate?.id;
            return (
              <button
                key={tpl.id}
                type="button"
                onClick={() => {
                  setCreatingNew(false);
                  setSelectedId(tpl.id);
                }}
                className={cn(
                  "w-full rounded-lg border p-3.5 text-left transition-colors cursor-pointer",
                  active
                    ? "border-[var(--accent-primary)] bg-[var(--accent-soft)]/60"
                    : "border-[var(--border-default)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)]/60",
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                    {tpl.name}
                  </span>
                  {tpl.isBuiltin ? (
                    <Badge variant="default">内置</Badge>
                  ) : (
                    <Badge variant="secondary">自定义</Badge>
                  )}
                </div>
                <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-[var(--text-muted)]">
                  {tpl.description || "无描述"}
                </p>
                <div className="mt-2 flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                  <span className="font-mono-code truncate max-w-[160px]">
                    {tpl.slug}
                  </span>
                  <span>
                    v{tpl.version} · {tpl.fields.length} 字段
                  </span>
                </div>
              </button>
            );
          })}
        </div>

        {/* Editor / Preview Panel */}
        <div className="space-y-4">
          <Card>
            <CardHeader className="flex-row flex-wrap items-start justify-between gap-2 space-y-0">
              <div>
                <div className="flex items-center gap-2">
                  <CardTitle>
                    {creatingNew
                      ? "新建自定义模板"
                      : activeTemplate?.name ?? "模板详情"}
                  </CardTitle>
                  {!creatingNew && activeTemplate && (
                    <Badge variant="outline" className="font-mono-code">
                      {activeTemplate.slug} · v{activeTemplate.version}
                    </Badge>
                  )}
                </div>
                <CardDescription className="mt-1">
                  {isReadOnly
                    ? "内置模板不可直接覆写；点击右侧「复制为自定义模板」即可派生编辑。"
                    : "若此模板已被项目或分析记录引用，保存时将自动递增版本号并保留历史快照。"}
                </CardDescription>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {activeTemplate && !creatingNew && (
                  <>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void handleExportJson(activeTemplate)}
                    >
                      <Download className="h-3.5 w-3.5" />
                      导出 JSON
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => void handleDuplicate(activeTemplate)}
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      复制为自定义
                    </Button>
                  </>
                )}
                {!isReadOnly && (
                  <>
                    {!creatingNew && activeTemplate && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="text-[var(--status-danger)] hover:text-[var(--status-danger)]"
                        onClick={() => setDeleteConfirmOpen(true)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        删除
                      </Button>
                    )}
                    <Button
                      type="button"
                      size="sm"
                      disabled={saving}
                      onClick={() => void handleSaveCustom()}
                    >
                      <Save className="h-3.5 w-3.5" />
                      {saving ? "保存中…" : "保存模板"}
                    </Button>
                  </>
                )}
              </div>
            </CardHeader>

            <CardContent className="space-y-4">
              {/* Metadata Fields */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="tpl-name">模板名称</Label>
                  <Input
                    id="tpl-name"
                    value={name}
                    disabled={isReadOnly}
                    onChange={(e) => setName(e.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>输出语言</Label>
                  <Select
                    value={outputLanguage}
                    disabled={isReadOnly}
                    onValueChange={setOutputLanguage}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="zh-CN">简体中文 (zh-CN)</SelectItem>
                      <SelectItem value="en-US">English (en-US)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="tpl-desc">适用场景说明</Label>
                  <Input
                    id="tpl-desc"
                    value={description}
                    disabled={isReadOnly}
                    onChange={(e) => setDescription(e.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="tpl-instr">补充约束指令（可选）</Label>
                  <Input
                    id="tpl-instr"
                    value={customInstructions}
                    disabled={isReadOnly}
                    onChange={(e) => setCustomInstructions(e.target.value)}
                    placeholder="例如：保留 p 值与 95% CI，未提及返回 null"
                  />
                </div>
              </div>

              {/* Fields Table / Editor */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[var(--text-secondary)]">
                    结构化提取字段（{fields.length}）
                  </span>
                  {!isReadOnly && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        setFields((prev) => [
                          ...prev,
                          emptyField(prev.length + 1),
                        ])
                      }
                    >
                      <Plus className="h-3.5 w-3.5" />
                      添加字段
                    </Button>
                  )}
                </div>

                {isReadOnly ? (
                  <div className="overflow-hidden rounded-lg border border-[var(--border-default)]">
                    <table className="w-full border-collapse text-left text-xs">
                      <thead>
                        <tr className="border-b border-[var(--border-default)] bg-[var(--bg-subtle)] text-[11px] text-[var(--text-muted)]">
                          <th className="px-3 py-2 font-medium">字段标签</th>
                          <th className="px-3 py-2 font-medium">JSON Key</th>
                          <th className="px-3 py-2 font-medium">类型</th>
                          <th className="px-3 py-2 font-medium">提取说明</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border-subtle)]">
                        {fields.map((field) => (
                          <tr key={field.key}>
                            <td className="whitespace-nowrap px-3 py-2.5 font-medium">
                              <div className="flex items-center gap-1.5">
                                <span>{field.label}</span>
                                <Badge
                                  variant={
                                    field.required ? "default" : "outline"
                                  }
                                >
                                  {field.required ? "必填" : "可选"}
                                </Badge>
                              </div>
                            </td>
                            <td className="font-mono-code whitespace-nowrap px-3 py-2.5 text-[11px] text-[var(--text-secondary)]">
                              {field.key}
                            </td>
                            <td className="font-mono-code whitespace-nowrap px-3 py-2.5 text-[11px] text-[var(--text-muted)]">
                              {field.dataType}
                            </td>
                            <td className="px-3 py-2.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                              {field.description}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {fields.map((field, idx) => (
                      <div
                        key={idx}
                        className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)]/35 p-3 space-y-2"
                      >
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1fr_110px_auto]">
                          <Input
                            className="font-mono-code h-7 text-xs"
                            value={field.key}
                            onChange={(e) =>
                              updateField(idx, { key: e.target.value })
                            }
                            placeholder="json_key"
                            aria-label="字段 JSON Key"
                          />
                          <Input
                            className="h-7 text-xs"
                            value={field.label}
                            onChange={(e) =>
                              updateField(idx, { label: e.target.value })
                            }
                            placeholder="中文显示标签"
                            aria-label="字段标签"
                          />
                          <Select
                            value={field.dataType}
                            onValueChange={(v) =>
                              updateField(idx, { dataType: v })
                            }
                          >
                            <SelectTrigger className="h-7 text-xs">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="text">text</SelectItem>
                              <SelectItem value="number">number</SelectItem>
                              <SelectItem value="enum">enum</SelectItem>
                              <SelectItem value="boolean">boolean</SelectItem>
                              <SelectItem value="list">list</SelectItem>
                            </SelectContent>
                          </Select>
                          <div className="flex items-center justify-end gap-1">
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7"
                              disabled={idx === 0}
                              onClick={() =>
                                setFields((prev) =>
                                  moveFieldItem(prev, idx, -1),
                                )
                              }
                              aria-label="上移字段"
                            >
                              <ArrowUp className="h-3.5 w-3.5" />
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7"
                              disabled={idx === fields.length - 1}
                              onClick={() =>
                                setFields((prev) => moveFieldItem(prev, idx, 1))
                              }
                              aria-label="下移字段"
                            >
                              <ArrowDown className="h-3.5 w-3.5" />
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7 text-[var(--status-danger)]"
                              disabled={fields.length <= 1}
                              onClick={() =>
                                setFields((prev) =>
                                  prev.filter((_, i) => i !== idx),
                                )
                              }
                              aria-label="删除字段"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-3">
                          <Input
                            className="h-7 flex-1 text-xs"
                            value={field.description}
                            onChange={(e) =>
                              updateField(idx, { description: e.target.value })
                            }
                            placeholder="详细描述该字段需要提取的内容与口径…"
                          />
                          <label className="flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)] cursor-pointer">
                            <Switch
                              checked={field.required}
                              onCheckedChange={(checked) =>
                                updateField(idx, { required: checked })
                              }
                            />
                            必填
                          </label>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <Separator />

              {/* Real-time System Prompt Preview (M7: Backend-generated) */}
              <div>
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-secondary)]">
                    <FileCode2 className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                    实时生成的 System Prompt 预览（后端同源）
                  </div>
                  <div className="flex items-center gap-3">
                    <label className="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)] cursor-pointer">
                      <Switch
                        checked={previewWithTranslation}
                        onCheckedChange={setPreviewWithTranslation}
                        aria-label="预览含标题和摘要翻译"
                      />
                      <span>含标题/摘要翻译</span>
                    </label>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void handleCopyPrompt()}
                    >
                      {copied ? (
                        <Check className="h-3.5 w-3.5 text-[var(--status-success)]" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      {copied ? t("templates.copied") : t("templates.copyPrompt")}
                    </Button>
                  </div>
                </div>
                <pre className="font-mono-code max-h-72 overflow-auto whitespace-pre-wrap rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)] p-3.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                  {systemPrompt}
                </pre>
              </div>
            </CardContent>
          </Card>
        </div>
      </div>

      {/* Import Template JSON Dialog */}
      <Dialog open={importDialogOpen} onOpenChange={setImportDialogOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>导入课题组模板 JSON</DialogTitle>
            <DialogDescription>
              粘贴从 ScholarMind 导出的模板 JSON，将作为新的自定义模板加入本地库。
            </DialogDescription>
          </DialogHeader>
          <Textarea
            className="font-mono-code min-h-[200px] text-xs"
            value={importJsonText}
            onChange={(e) => setImportJsonText(e.target.value)}
            placeholder='{"schemaVersion": 1, "name": "...", "fields": [...]}'
          />
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setImportDialogOpen(false)}
            >
              取消
            </Button>
            <Button
              disabled={!importJsonText.trim()}
              onClick={() => void handleImportJson()}
            >
              导入模板
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Export Template JSON Dialog */}
      <Dialog
        open={Boolean(exportJsonModal)}
        onOpenChange={(open) => !open && setExportJsonModal(null)}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>导出模板 JSON（课题组分享）</DialogTitle>
            <DialogDescription>
              复制以下 JSON 分享给课题组成员，对方可在模板中心一键导入。
            </DialogDescription>
          </DialogHeader>
          <pre className="font-mono-code max-h-72 overflow-auto rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)] p-3 text-[11px]">
            {exportJsonModal}
          </pre>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setExportJsonModal(null)}
            >
              关闭
            </Button>
            <Button
              onClick={() => {
                if (exportJsonModal) {
                  void navigator.clipboard.writeText(exportJsonModal);
                  pushToast({ title: "模板 JSON 已复制到剪贴板", variant: "success" });
                }
              }}
            >
              <Copy className="h-3.5 w-3.5" />
              复制 JSON
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Version Bump Project Upgrade Prompt */}
      <Dialog
        open={Boolean(upgradePromptState)}
        onOpenChange={(open) => {
          if (!open && !upgradingProjects) setUpgradePromptState(null);
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              已生成新版本 v{upgradePromptState?.newTemplate.version}
            </DialogTitle>
            <DialogDescription>
              检测到有 {upgradePromptState?.boundProjects.length} 个项目仍绑定旧版模板，是否将其同步切换至新版本？
            </DialogDescription>
          </DialogHeader>
          {upgradePromptState && (
            <div className="max-h-36 space-y-1 overflow-y-auto rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 p-2.5 text-xs">
              {upgradePromptState.boundProjects.map((p) => (
                <div key={p.id} className="truncate text-[var(--text-secondary)]">
                  • {p.name}
                </div>
              ))}
            </div>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={upgradingProjects}
              onClick={() => setUpgradePromptState(null)}
            >
              保留旧版绑定
            </Button>
            <Button
              type="button"
              disabled={upgradingProjects}
              onClick={async () => {
                if (!upgradePromptState) return;
                setUpgradingProjects(true);
                try {
                  for (const proj of upgradePromptState.boundProjects) {
                    await updateProject(proj.id, {
                      templateId: upgradePromptState.newTemplate.id,
                    });
                  }
                  pushToast({
                    title: `已将 ${upgradePromptState.boundProjects.length} 个项目升级至 v${upgradePromptState.newTemplate.version}`,
                    variant: "success",
                  });
                  setUpgradePromptState(null);
                } catch (err) {
                  pushToast({
                    title: "同步切换项目模板失败",
                    description: extractErrorMessage(err),
                    variant: "error",
                  });
                } finally {
                  setUpgradingProjects(false);
                }
              }}
            >
              {upgradingProjects ? "切换中…" : "同步切换至新版"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Confirm Dialog */}
      <Dialog open={deleteConfirmOpen} onOpenChange={setDeleteConfirmOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>确认删除自定义模板？</DialogTitle>
            <DialogDescription>
              将软删除「{activeTemplate?.name}」，不影响历史已生成的 AI 分析结果。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setDeleteConfirmOpen(false)}
            >
              取消
            </Button>
            <Button
              variant="destructive"
              onClick={() => void handleDeleteCustom()}
            >
              确认删除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
