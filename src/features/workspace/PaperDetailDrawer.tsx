import * as React from "react";
import {
  AlertTriangle,
  Award,
  Check,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Loader2,
  Pencil,
  RotateCcw,
  Save,
  Sparkles,
  Trash2,
  Undo2,
  X,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { getMetricShortLabel } from "@/lib/metrics";
import { formatSourceTypeLabel } from "@/lib/quality";
import { SCREENING_STATUS_OPTIONS } from "@/lib/reviewHelpers";
import { api } from "@/lib/tauri";
import { cn } from "@/lib/utils";
import type {
  AnalysisDetailDto,
  JournalMetricsDto,
  MetricDefinition,
  ProjectPaperDetailDto,
  ScreeningStatus,
  TemplateDto,
} from "@/types/ipc";

interface PaperDetailDrawerProps {
  detail: ProjectPaperDetailDto | null;
  analysisDetail: AnalysisDetailDto | null;
  journalMetrics: JournalMetricsDto | null;
  metricCatalog: MetricDefinition[];
  boundTemplate: TemplateDto | null;
  loading: boolean;
  onClose: () => void;
  onUpdateScreening: (
    paperId: string,
    status: ScreeningStatus,
    note?: string,
  ) => Promise<void>;
  onSavePaperEdits: (
    paperId: string,
    editedJson: Record<string, unknown>,
  ) => Promise<void>;
  onResetPaperEdits: (paperId: string) => Promise<void>;
  onForceRerun: (paperId: string) => void;
  onRemoveFromProject: (paperId: string) => void;
}

export function PaperDetailDrawer({
  detail,
  analysisDetail,
  journalMetrics,
  metricCatalog,
  boundTemplate,
  loading,
  onClose,
  onUpdateScreening,
  onSavePaperEdits,
  onResetPaperEdits,
  onForceRerun,
  onRemoveFromProject,
}: PaperDetailDrawerProps) {
  const [showExtra, setShowExtra] = React.useState(false);
  const [showRawAi, setShowRawAi] = React.useState(false);

  const [noteDraft, setNoteDraft] = React.useState("");
  const [savingNote, setSavingNote] = React.useState(false);

  const [editingFieldKey, setEditingFieldKey] = React.useState<string | null>(
    null,
  );
  const [fieldDraft, setFieldDraft] = React.useState("");
  const [savingField, setSavingField] = React.useState(false);

  React.useEffect(() => {
    setNoteDraft(detail?.screeningNote ?? "");
    setEditingFieldKey(null);
    setFieldDraft("");
  }, [detail?.paperId, detail?.screeningNote]);

  if (loading) {
    return (
      <aside className="flex h-full flex-col items-center justify-center rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-6 text-xs text-[var(--text-muted)]">
        <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-primary)]" />
        <span className="mt-2">正在加载题录与分析结果…</span>
      </aside>
    );
  }

  if (!detail) {
    return (
      <aside className="flex h-full flex-col items-center justify-center rounded-lg border border-dashed border-[var(--border-default)] bg-[var(--bg-surface)]/50 p-6 text-center text-xs text-[var(--text-muted)]">
        点击左侧任意文献（或按 ↑/↓ / j/k）查看题录、初筛标记与人工修订字段
      </aside>
    );
  }

  const currentStatus = (detail.screeningStatus ||
    "unreviewed") as ScreeningStatus;
  const noteDirty = noteDraft !== (detail.screeningNote ?? "");

  const handleScreeningClick = async (nextStatus: ScreeningStatus) => {
    await onUpdateScreening(detail.paperId, nextStatus, noteDraft);
  };

  const handleSaveNote = async () => {
    setSavingNote(true);
    try {
      await onUpdateScreening(detail.paperId, currentStatus, noteDraft);
    } finally {
      setSavingNote(false);
    }
  };

  const extraEntries = Object.entries(detail.extraFields ?? {}).filter(
    ([, val]) => val !== null && val !== undefined && String(val).trim() !== "",
  );

  const metricEntries = journalMetrics
    ? Object.entries(journalMetrics.metrics).filter(([, v]) => Boolean(v))
    : [];

  const structuredObj = analysisDetail?.structuredJson ?? {};
  const editedObj = analysisDetail?.editedJson ?? null;
  const isEdited = Boolean(editedObj && Object.keys(editedObj).length > 0);
  const effectiveMap: Record<string, unknown> = {
    ...structuredObj,
    ...(editedObj ?? {}),
  };

  const beginEditField = (key: string, currentVal: unknown) => {
    setEditingFieldKey(key);
    if (currentVal === null || currentVal === undefined) {
      setFieldDraft("");
    } else if (Array.isArray(currentVal)) {
      setFieldDraft(currentVal.join("；"));
    } else {
      setFieldDraft(String(currentVal));
    }
  };

  const handleSaveFieldEdit = async (key: string) => {
    setSavingField(true);
    try {
      const nextEdited: Record<string, unknown> = {
        ...(editedObj ?? {}),
        [key]: fieldDraft.trim().length > 0 ? fieldDraft.trim() : null,
      };
      await onSavePaperEdits(detail.paperId, nextEdited);
      setEditingFieldKey(null);
    } finally {
      setSavingField(false);
    }
  };

  const templateFields = boundTemplate?.fields ?? [];
  const extraAiKeys = Object.keys(effectiveMap).filter(
    (k) => !templateFields.some((f) => f.key === k),
  );

  return (
    <aside className="flex h-full flex-col overflow-hidden rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)]">
      {/* Header */}
      <div className="flex items-start justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant="outline">
            {formatSourceTypeLabel(detail.sourceType)}
          </Badge>
          {detail.publicationYear && (
            <Badge variant="secondary">{detail.publicationYear}</Badge>
          )}
          {detail.reusedFromCache && (
            <Badge variant="success">
              <Sparkles className="h-3 w-3" />
              缓存复用 · 零耗费
            </Badge>
          )}
          {isEdited && (
            <Badge variant="default">
              <Pencil className="h-2.5 w-2.5" />
              已人工修订
            </Badge>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
          aria-label="关闭详情面板"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 space-y-4 overflow-y-auto p-4">
        {/* Top Screening Segmented Bar & Note */}
        <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)]/35 p-3 space-y-2.5">
          <div className="flex items-center justify-between text-[11px] font-semibold text-[var(--text-secondary)]">
            <span>文献初筛判定</span>
            <span className="font-normal text-[var(--text-muted)]">
              快捷键 1 / 2 / 3 / 0
            </span>
          </div>
          <div className="grid grid-cols-4 gap-1.5">
            {SCREENING_STATUS_OPTIONS.map((opt) => {
              const active = currentStatus === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => void handleScreeningClick(opt.value)}
                  className={cn(
                    "flex items-center justify-center gap-1 rounded-md border px-2 py-1.5 text-xs font-medium transition-colors cursor-pointer",
                    active
                      ? opt.value === "include"
                        ? "border-[var(--status-success)] bg-[var(--status-success-bg)] text-[var(--status-success)]"
                        : opt.value === "exclude"
                          ? "border-[var(--status-danger)] bg-[var(--status-danger-bg)] text-[var(--status-danger)]"
                          : opt.value === "maybe"
                            ? "border-[var(--status-warning)] bg-[var(--status-warning-bg)] text-[var(--status-warning)]"
                            : "border-[var(--accent-primary)] bg-[var(--accent-soft)] text-[var(--accent-primary)]"
                      : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]",
                  )}
                >
                  {opt.label}
                  <span className="font-mono-code text-[10px] opacity-70">
                    {opt.shortcut}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="space-y-1.5">
            <textarea
              value={noteDraft}
              onChange={(e) => setNoteDraft(e.target.value)}
              rows={2}
              placeholder="输入纳入/排除理由或个人批注…"
              className="w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
            />
            {noteDirty && (
              <div className="flex justify-end">
                <Button
                  type="button"
                  size="sm"
                  className="h-7 text-[11px]"
                  disabled={savingNote}
                  onClick={() => void handleSaveNote()}
                >
                  {savingNote ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Save className="h-3 w-3" />
                  )}
                  保存初筛备注
                </Button>
              </div>
            )}
          </div>
        </div>

        {/* Title & Metadata */}
        <div>
          <h3 className="text-sm font-semibold leading-snug text-[var(--text-primary)]">
            {detail.title}
          </h3>
          {(detail.journalFull || detail.journalAbbr) && (
            <p className="mt-1.5 text-xs font-medium text-[var(--text-secondary)]">
              {detail.journalFull ?? detail.journalAbbr}
              {detail.journalFull &&
                detail.journalAbbr &&
                detail.journalFull !== detail.journalAbbr && (
                  <span className="ml-1.5 font-normal text-[var(--text-muted)]">
                    ({detail.journalAbbr})
                  </span>
                )}
            </p>
          )}
          {detail.authors.length > 0 && (
            <p className="mt-1 text-xs leading-relaxed text-[var(--text-muted)]">
              {detail.authors.join(", ")}
            </p>
          )}
        </div>

        {/* External Links */}
        <div className="flex flex-wrap gap-2">
          {detail.doi && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                const cleanDoi = detail.doi!
                  .trim()
                  .replace(/^https?:\/\/(dx\.)?doi\.org\//i, "")
                  .replace(/^doi:/i, "")
                  .trim();
                if (cleanDoi) {
                  void api.openExternalUrl(`https://doi.org/${cleanDoi}`);
                }
              }}
            >
              DOI: {detail.doi}
              <ExternalLink className="h-3 w-3" />
            </Button>
          )}
          {detail.pmid && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() =>
                void api.openExternalUrl(
                  `https://pubmed.ncbi.nlm.nih.gov/${detail.pmid}/`,
                )
              }
            >
              PubMed: {detail.pmid}
              <ExternalLink className="h-3 w-3" />
            </Button>
          )}
        </div>

        {/* EasyScholar Journal Metrics Card */}
        {metricEntries.length > 0 && (
          <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)]/40 p-3 space-y-2">
            <div className="flex items-center justify-between text-[11px] font-semibold text-[var(--text-secondary)]">
              <span className="flex items-center gap-1.5">
                <Award className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                EasyScholar 期刊指标（{metricEntries.length} 项）
              </span>
              {journalMetrics?.isExpired && (
                <Badge variant="warning" className="text-[10px]">
                  缓存已过期
                </Badge>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {metricEntries.map(([key, val]) => (
                <Badge key={key} variant="secondary" className="text-[11px]">
                  <span className="text-[var(--text-muted)]">
                    {getMetricShortLabel(key, metricCatalog)}:
                  </span>{" "}
                  <span className="font-medium text-[var(--text-primary)]">
                    {val}
                  </span>
                </Badge>
              ))}
            </div>
          </div>
        )}

        {/* AI Structured Extraction Result Card with Per-Field CoW Editing */}
        <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)]/30 p-3.5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold">
              <Sparkles className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
              结构化提取与人工修订
            </div>
            <div className="flex items-center gap-1.5">
              {isEdited && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 text-[11px] text-[var(--status-warning)]"
                  onClick={() => void onResetPaperEdits(detail.paperId)}
                >
                  <Undo2 className="h-3 w-3" />
                  还原 AI 原值
                </Button>
              )}
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 text-[11px]"
                onClick={() => onForceRerun(detail.paperId)}
              >
                <RotateCcw className="h-3 w-3" />
                强制重跑
              </Button>
            </div>
          </div>

          {detail.reusedFromCache && (
            <div className="rounded-md border border-[var(--accent-primary)]/20 bg-[var(--accent-soft)]/50 px-2.5 py-1.5 text-[11px] text-[var(--text-secondary)]">
              当前结果复用自跨项目缓存；人工编辑任意字段时将自动执行
              Copy-on-Write 为本项目派生独立副本，绝不修改其他项目快照。
            </div>
          )}

          {analysisDetail && (
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <Badge
                variant={
                  analysisDetail.status === "succeeded"
                    ? "success"
                    : analysisDetail.status === "unknown_billed"
                      ? "warning"
                      : analysisDetail.status === "failed"
                        ? "danger"
                        : "default"
                }
              >
                {analysisDetail.status === "succeeded"
                  ? "已成功"
                  : analysisDetail.status === "unknown_billed"
                    ? "结果未知 · 可能已计费"
                    : analysisDetail.status === "failed"
                      ? "失败"
                      : analysisDetail.status}
              </Badge>
              <span className="font-mono-code text-[var(--text-muted)]">
                {analysisDetail.modelId} · 尝试 {analysisDetail.attempts} 次
              </span>
            </div>
          )}

          {analysisDetail?.errorMessage && (
            <div className="flex items-start gap-1.5 rounded-md border border-[var(--status-warning)]/30 bg-[var(--status-warning-bg)] px-2.5 py-2 text-[11px] text-[var(--status-warning)]">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{analysisDetail.errorMessage}</span>
            </div>
          )}

          {templateFields.length > 0 ? (
            <div className="space-y-2">
              {templateFields.map((f) => {
                const rawVal = effectiveMap[f.key];
                const isFieldEdited = Boolean(
                  editedObj && Object.prototype.hasOwnProperty.call(editedObj, f.key),
                );
                const isEditingThis = editingFieldKey === f.key;
                const display =
                  rawVal === null || rawVal === undefined || rawVal === ""
                    ? "未报告 (null)"
                    : Array.isArray(rawVal)
                      ? rawVal.join("；")
                      : String(rawVal);

                return (
                  <div
                    key={f.key}
                    className={cn(
                      "rounded-md border bg-[var(--bg-surface)] px-3 py-2",
                      isFieldEdited
                        ? "border-[var(--accent-primary)]/40"
                        : "border-[var(--border-subtle)]",
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-secondary)]">
                        <span>{f.label}</span>
                        {isFieldEdited && (
                          <span className="rounded bg-[var(--accent-soft)] px-1 py-0.5 text-[9px] font-medium text-[var(--accent-primary)]">
                            人工修订
                          </span>
                        )}
                      </div>
                      {!isEditingThis && (
                        <button
                          type="button"
                          onClick={() => beginEditField(f.key, rawVal)}
                          className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                        >
                          <Pencil className="h-2.5 w-2.5" />
                          编辑
                        </button>
                      )}
                    </div>

                    {isEditingThis ? (
                      <div className="mt-1.5 space-y-1.5">
                        <textarea
                          value={fieldDraft}
                          onChange={(e) => setFieldDraft(e.target.value)}
                          rows={3}
                          className="w-full rounded border border-[var(--accent-primary)] bg-[var(--bg-surface)] px-2 py-1.5 text-xs text-[var(--text-primary)] focus:outline-none"
                          autoFocus
                        />
                        <div className="flex justify-end gap-1.5">
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-6 text-[11px]"
                            onClick={() => setEditingFieldKey(null)}
                          >
                            取消
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            className="h-6 text-[11px]"
                            disabled={savingField}
                            onClick={() => void handleSaveFieldEdit(f.key)}
                          >
                            {savingField ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Check className="h-3 w-3" />
                            )}
                            保存修订
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <div className="mt-1 whitespace-pre-line text-xs leading-relaxed text-[var(--text-primary)]">
                        {display}
                      </div>
                    )}
                  </div>
                );
              })}

              {extraAiKeys.map((k) => {
                const val = effectiveMap[k];
                return (
                  <div
                    key={k}
                    className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2"
                  >
                    <div className="font-mono-code text-[11px] font-semibold text-[var(--text-muted)]">
                      {k}
                    </div>
                    <div className="mt-1 whitespace-pre-line text-xs text-[var(--text-primary)]">
                      {val === null || val === undefined ? "null" : String(val)}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="text-xs text-[var(--text-muted)]">
              当前项目尚未绑定提取模板，或尚无分析结果。
            </p>
          )}

          {analysisDetail?.rawResponse && (
            <div className="rounded-md border border-[var(--border-subtle)]">
              <button
                type="button"
                onClick={() => setShowRawAi((v) => !v)}
                className="flex w-full items-center justify-between px-2.5 py-1.5 text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <span>原始 AI 响应文本</span>
                {showRawAi ? (
                  <ChevronUp className="h-3.5 w-3.5" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5" />
                )}
              </button>
              {showRawAi && (
                <pre className="font-mono-code max-h-48 overflow-auto whitespace-pre-wrap border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5 text-[10px] text-[var(--text-secondary)]">
                  {analysisDetail.rawResponse}
                </pre>
              )}
            </div>
          )}
        </div>

        <Separator />

        {/* Abstract */}
        <div className="space-y-1.5">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            摘要
          </div>
          {detail.abstractText ? (
            <div className="whitespace-pre-line text-xs leading-relaxed text-[var(--text-secondary)]">
              {detail.abstractText}
            </div>
          ) : (
            <p className="rounded-md border border-dashed border-[var(--border-default)] p-3 text-xs text-[var(--text-muted)]">
              该文献暂无摘要（已自动支持无摘要题录兜底提取，不臆造结论）。
            </p>
          )}
        </div>

        {/* Keywords */}
        {detail.keywords.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              关键词 / MeSH ({detail.keywords.length})
            </div>
            <div className="flex flex-wrap gap-1.5">
              {detail.keywords.map((kw) => (
                <Badge key={kw} variant="secondary">
                  {kw}
                </Badge>
              ))}
            </div>
          </div>
        )}

        {/* Source File & Extended Metadata */}
        <div className="space-y-2">
          {detail.sourceFile && (
            <div className="text-[11px] text-[var(--text-muted)]">
              导入来源文件：
              <span className="font-mono-code text-[var(--text-secondary)]">
                {detail.sourceFile}
              </span>
            </div>
          )}

          {extraEntries.length > 0 && (
            <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40">
              <button
                type="button"
                onClick={() => setShowExtra((v) => !v)}
                className="flex w-full items-center justify-between px-3 py-2 text-left text-[11px] font-medium text-[var(--text-secondary)] cursor-pointer"
              >
                <span>扩展元数据字段 ({extraEntries.length})</span>
                {showExtra ? (
                  <ChevronUp className="h-3.5 w-3.5" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5" />
                )}
              </button>
              {showExtra && (
                <div className="divide-y divide-[var(--border-subtle)] border-t border-[var(--border-subtle)] px-3 py-1.5 text-[11px]">
                  {extraEntries.map(([k, v]) => (
                    <div
                      key={k}
                      className="flex items-start justify-between gap-3 py-1"
                    >
                      <span className="font-mono-code shrink-0 text-[var(--text-muted)]">
                        {k}
                      </span>
                      <span className="text-right break-all text-[var(--text-secondary)]">
                        {Array.isArray(v) ? v.join(", ") : String(v)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Footer Actions */}
      <div className="flex items-center justify-between border-t border-[var(--border-subtle)] px-4 py-2.5">
        <span className="text-[11px] text-[var(--text-muted)]">
          移出仅解除项目关联，保留全局文献
        </span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="text-[var(--status-danger)] hover:text-[var(--status-danger)]"
          onClick={() => onRemoveFromProject(detail.paperId)}
        >
          <Trash2 className="h-3.5 w-3.5" />
          移出项目
        </Button>
      </div>
    </aside>
  );
}
