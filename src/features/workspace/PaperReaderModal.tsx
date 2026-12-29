import * as React from "react";
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ExternalLink,
  Loader2,
  Pencil,
  RotateCcw,
  Save,
  Sparkles,
  X,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { getMetricShortLabel } from "@/lib/metrics";
import { formatSourceTypeLabel } from "@/lib/quality";
import {
  isModalEditableEventTarget,
  SCREENING_STATUS_OPTIONS,
} from "@/lib/reviewHelpers";
import { api } from "@/lib/tauri";
import { cn, extractErrorMessage } from "@/lib/utils";
import { useAppStore } from "@/stores/useAppStore";
import { useProjectStore } from "@/stores/useProjectStore";
import type { ReviewPaperRowDto, ScreeningStatus } from "@/types/ipc";

interface PaperReaderModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** P2-2: Filtered & sorted rows from PaperReviewTable so prev/next & counter stay 100% synced */
  displayedPapers?: ReviewPaperRowDto[];
}

type AbstractViewMode = "bilingual" | "original" | "zh";

function normalizeJournalKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function PaperReaderModal({
  open,
  onOpenChange,
  displayedPapers,
}: PaperReaderModalProps) {
  const { settings, metricCatalog } = useAppStore();
  const {
    activeProjectId,
    projectDetail,
    papers,
    selectedPaperId,
    selectedPaperDetail,
    selectedPaperAnalysis,
    paperDetailLoading,
    journalMetrics,
    selectPaper,
    updateScreening,
    savePaperEdits,
    resetPaperEdits,
  } = useProjectStore();
  const { pushToast } = useToast();

  const screeningEnabled = Boolean(settings.enableScreeningMode);
  const boundTemplate = projectDetail?.boundTemplate ?? null;

  const [abstractView, setAbstractView] =
    React.useState<AbstractViewMode>("bilingual");
  const [autoAdvanceOnScreen, setAutoAdvanceOnScreen] = React.useState(false);

  // Inline CoW edit states
  const [editingTitleZh, setEditingTitleZh] = React.useState(false);
  const [titleZhDraft, setTitleZhDraft] = React.useState("");
  const [editingAbstractZh, setEditingAbstractZh] = React.useState(false);
  const [abstractZhDraft, setAbstractZhDraft] = React.useState("");
  const [editingFieldKey, setEditingFieldKey] = React.useState<string | null>(
    null,
  );
  const [fieldDraft, setFieldDraft] = React.useState("");
  const [savingEdit, setSavingEdit] = React.useState(false);

  // Collapsible sections (auto-collapsed on paper switch: L4)
  const [showExtra, setShowExtra] = React.useState(false);
  const [showRawAi, setShowRawAi] = React.useState(false);

  const activeList = displayedPapers ?? papers;

  // Personal note with auto-save before switching paper or closing modal (L4 + P2-2 dedup lock)
  const [noteDraft, setNoteDraft] = React.useState("");
  const [savingNote, setSavingNote] = React.useState(false);
  const noteDraftRef = React.useRef("");
  const savedNoteRef = React.useRef("");
  const currentPaperIdRef = React.useRef<string | null>(null);
  const currentStatusRef = React.useRef<ScreeningStatus>("unreviewed");
  const flushingPromiseRef = React.useRef<Promise<void> | null>(null);

  const [rerunning, setRerunning] = React.useState(false);

  // Keep a ref to latest selectedPaperDetail so paper-switch effect (L4) never re-runs on note/status updates
  const latestDetailRef = React.useRef(selectedPaperDetail);
  latestDetailRef.current = selectedPaperDetail;

  // L4: Reset editing states & collapsible panels ONLY when paperId changes,
  // NEVER when screeningNote or screeningStatus updates on the same paper!
  const activeDetailPaperId = selectedPaperDetail?.paperId ?? null;
  React.useEffect(() => {
    setEditingTitleZh(false);
    setEditingAbstractZh(false);
    setEditingFieldKey(null);
    setShowExtra(false);
    setShowRawAi(false);

    const d = latestDetailRef.current;
    const initialNote = d?.screeningNote ?? "";
    setNoteDraft(initialNote);
    noteDraftRef.current = initialNote;
    savedNoteRef.current = initialNote;
    currentPaperIdRef.current = activeDetailPaperId;
    currentStatusRef.current = (d?.screeningStatus ??
      "unreviewed") as ScreeningStatus;
  }, [activeDetailPaperId]);

  // Keep latest screeningStatus ref synced without disturbing active editors
  React.useEffect(() => {
    if (selectedPaperDetail?.paperId === currentPaperIdRef.current) {
      currentStatusRef.current = (selectedPaperDetail?.screeningStatus ??
        "unreviewed") as ScreeningStatus;
    }
  }, [selectedPaperDetail?.screeningStatus, selectedPaperDetail?.paperId]);

  const flushDirtyNote = React.useCallback(async () => {
    if (flushingPromiseRef.current) {
      await flushingPromiseRef.current;
      return;
    }
    const pid = currentPaperIdRef.current;
    if (!pid) return;
    if (noteDraftRef.current === savedNoteRef.current) return;
    const textToSave = noteDraftRef.current;
    const statusToKeep = currentStatusRef.current;
    const promise = (async () => {
      setSavingNote(true);
      try {
        await updateScreening([pid], statusToKeep, textToSave);
        savedNoteRef.current = textToSave;
      } catch (err) {
        pushToast({
          title: "自动保存备注失败",
          description: extractErrorMessage(err),
          variant: "error",
        });
      } finally {
        setSavingNote(false);
        flushingPromiseRef.current = null;
      }
    })();
    flushingPromiseRef.current = promise;
    await promise;
  }, [pushToast, updateScreening]);

  const currentIdx = React.useMemo(
    () => activeList.findIndex((p) => p.paperId === selectedPaperId),
    [activeList, selectedPaperId],
  );
  const hasPrev = currentIdx > 0;
  const hasNext = currentIdx >= 0 && currentIdx < activeList.length - 1;

  const navigateToIndex = React.useCallback(
    async (targetIdx: number) => {
      if (targetIdx < 0 || targetIdx >= activeList.length) return;
      await flushDirtyNote();
      const target = activeList[targetIdx];
      if (target) {
        await selectPaper(target.paperId);
      }
    },
    [activeList, flushDirtyNote, selectPaper],
  );

  const handleClose = React.useCallback(async () => {
    await flushDirtyNote();
    onOpenChange(false);
  }, [flushDirtyNote, onOpenChange]);

  const handleScreenInModal = React.useCallback(
    async (status: ScreeningStatus) => {
      if (!selectedPaperId) return;
      const idxBefore = currentIdx;
      const nextPaperId =
        autoAdvanceOnScreen &&
        idxBefore >= 0 &&
        idxBefore < activeList.length - 1
          ? activeList[idxBefore + 1]?.paperId
          : null;
      try {
        await updateScreening([selectedPaperId], status, noteDraftRef.current);
        savedNoteRef.current = noteDraftRef.current;
        const remainingStorePapers = useProjectStore.getState().papers;
        // P2-2: Auto-close modal cleanly if active screening filter now has 0 remaining papers
        if (remainingStorePapers.length === 0) {
          onOpenChange(false);
          pushToast({
            title: "当前筛选条件下的文献已全部筛完",
            variant: "success",
          });
          return;
        }
        if (autoAdvanceOnScreen && nextPaperId) {
          const stillInList = remainingStorePapers.some(
            (p) => p.paperId === nextPaperId,
          );
          if (stillInList) {
            await selectPaper(nextPaperId);
          }
        }
      } catch (err) {
        pushToast({
          title: "更新初筛状态失败",
          description: extractErrorMessage(err),
          variant: "error",
        });
      }
    },
    [
      activeList,
      autoAdvanceOnScreen,
      currentIdx,
      onOpenChange,
      pushToast,
      selectPaper,
      selectedPaperId,
      updateScreening,
    ],
  );

  // Keyboard navigation inside PaperReaderModal
  React.useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isModalEditableEventTarget(event.target)) return;

      const key = event.key;
      const lower = key.toLowerCase();

      if (key === "ArrowLeft" || key === "ArrowUp" || lower === "k") {
        if (hasPrev) {
          event.preventDefault();
          void navigateToIndex(currentIdx - 1);
        }
        return;
      }

      if (key === "ArrowRight" || key === "ArrowDown" || lower === "j") {
        if (hasNext) {
          event.preventDefault();
          void navigateToIndex(currentIdx + 1);
        }
        return;
      }

      if (screeningEnabled) {
        const statusByKey: Record<string, ScreeningStatus> = {
          "1": "include",
          "2": "exclude",
          "3": "maybe",
          "0": "unreviewed",
        };
        const targetStatus = statusByKey[key];
        if (targetStatus) {
          event.preventDefault();
          void handleScreenInModal(targetStatus);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    open,
    hasPrev,
    hasNext,
    currentIdx,
    navigateToIndex,
    screeningEnabled,
    handleScreenInModal,
  ]);

  const detail = selectedPaperDetail;
  const analysis = selectedPaperAnalysis;

  // P1-1: Backend `get_project_journal_metrics` returns a map keyed by `paperId`;
  // look up `journalMetrics[detail.paperId]` first, then fall back to journal name keys.
  const matchedJournalMetrics = React.useMemo(() => {
    if (!detail) return null;
    if (journalMetrics[detail.paperId]) {
      return journalMetrics[detail.paperId];
    }
    const candidates = [detail.journalFull, detail.journalAbbr].filter(
      (s): s is string => Boolean(s && s.trim()),
    );
    for (const c of candidates) {
      const direct = journalMetrics[c];
      if (direct) return direct;
      const norm = normalizeJournalKey(c);
      if (journalMetrics[norm]) return journalMetrics[norm];
      const stripped = normalizeJournalKey(c.replace(/\s*\([^)]*\)\s*$/, ""));
      if (journalMetrics[stripped]) return journalMetrics[stripped];
    }
    return null;
  }, [detail, journalMetrics]);

  // Effective structured fields (AI original + local editedJson)
  const effectiveFieldsMap = React.useMemo(() => {
    const merged: Record<string, unknown> = {
      ...(analysis?.structuredJson ?? {}),
      ...(analysis?.editedJson ?? {}),
    };
    return merged;
  }, [analysis]);

  const orderedFieldEntries = React.useMemo(() => {
    const entries: Array<{
      key: string;
      label: string;
      value: string;
      isEdited: boolean;
    }> = [];
    const seen = new Set<string>();
    const editedKeys = new Set(Object.keys(analysis?.editedJson ?? {}));

    for (const field of boundTemplate?.fields ?? []) {
      seen.add(field.key);
      const raw = effectiveFieldsMap[field.key];
      const val =
        raw === null || raw === undefined
          ? ""
          : Array.isArray(raw)
            ? raw.join("；")
            : String(raw);
      entries.push({
        key: field.key,
        label: field.label,
        value: val,
        isEdited: editedKeys.has(field.key),
      });
    }

    for (const [k, raw] of Object.entries(effectiveFieldsMap)) {
      if (seen.has(k)) continue;
      const val =
        raw === null || raw === undefined
          ? ""
          : Array.isArray(raw)
            ? raw.join("；")
            : String(raw);
      entries.push({
        key: k,
        label: k,
        value: val,
        isEdited: editedKeys.has(k),
      });
    }
    return entries;
  }, [analysis?.editedJson, boundTemplate?.fields, effectiveFieldsMap]);

  const effectiveTitleZh = analysis?.titleZh ?? null;
  const effectiveAbstractZh = analysis?.abstractZh ?? null;
  const hasAnyManualEdits = Boolean(
    analysis?.hasManualEdits ||
      analysis?.editedTitleZh ||
      analysis?.editedAbstractZh ||
      (analysis?.editedJson && Object.keys(analysis.editedJson).length > 0),
  );

  const handleSaveTitleZh = async () => {
    if (!detail) return;
    setSavingEdit(true);
    try {
      // P1-6: Pass empty string `""` (NOT null) when cleared so backend removes manual override
      await savePaperEdits(
        detail.paperId,
        undefined,
        titleZhDraft.trim(),
        undefined,
      );
      setEditingTitleZh(false);
      pushToast({ title: "中文标题译文已保存", variant: "success" });
    } catch (err) {
      pushToast({
        title: "保存标题译文失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    } finally {
      setSavingEdit(false);
    }
  };

  const handleSaveAbstractZh = async () => {
    if (!detail) return;
    setSavingEdit(true);
    try {
      // P1-6: Pass empty string `""` (NOT null) when cleared so backend removes manual override
      await savePaperEdits(
        detail.paperId,
        undefined,
        undefined,
        abstractZhDraft.trim(),
      );
      setEditingAbstractZh(false);
      pushToast({ title: "中文摘要译文已保存", variant: "success" });
    } catch (err) {
      pushToast({
        title: "保存摘要译文失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    } finally {
      setSavingEdit(false);
    }
  };

  const handleSaveFieldEdit = async (fieldKey: string) => {
    if (!detail) return;
    setSavingEdit(true);
    try {
      const nextEdited: Record<string, unknown> = {
        ...(analysis?.editedJson ?? {}),
        [fieldKey]: fieldDraft,
      };
      await savePaperEdits(detail.paperId, nextEdited, undefined, undefined);
      setEditingFieldKey(null);
      pushToast({ title: "人工修订已保存（写时复制）", variant: "success" });
    } catch (err) {
      pushToast({
        title: "保存修订失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    } finally {
      setSavingEdit(false);
    }
  };

  const handleResetEdits = async () => {
    if (!detail) return;
    setSavingEdit(true);
    try {
      await resetPaperEdits(detail.paperId);
      setEditingTitleZh(false);
      setEditingAbstractZh(false);
      setEditingFieldKey(null);
      pushToast({ title: "已还原为 AI 原值", variant: "success" });
    } catch (err) {
      pushToast({
        title: "还原失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    } finally {
      setSavingEdit(false);
    }
  };

  const handleRerunSingle = async () => {
    if (!activeProjectId || !detail) return;
    setRerunning(true);
    try {
      await api.rerunSinglePaper(activeProjectId, detail.paperId);
      pushToast({
        title: "已提交单篇强制重跑",
        description: "如重跑失败将自动保留现有成功分析结果。",
        variant: "success",
      });
    } catch (err) {
      pushToast({
        title: "重跑失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    } finally {
      setRerunning(false);
    }
  };

  const extraEntries = detail ? Object.entries(detail.extraFields ?? {}) : [];

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          void handleClose();
        } else {
          onOpenChange(true);
        }
      }}
    >
      <DialogContent
        hideClose
        aria-describedby={undefined}
        className="flex h-[86vh] max-h-[900px] w-[88vw] max-w-[1360px] flex-col gap-0 overflow-hidden p-0"
      >
        <DialogTitle className="sr-only">论文详情阅读器</DialogTitle>

        {/* ── Sticky Top Navigation & Action Bar ── */}
        <div className="flex h-13 shrink-0 items-center justify-between gap-3 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-4">
          {/* Left: Prev / Counter / Next */}
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 px-2.5 text-xs"
              disabled={!hasPrev}
              onClick={() => void navigateToIndex(currentIdx - 1)}
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              上一篇
            </Button>
            <span className="px-2 font-mono-code text-xs text-[var(--text-secondary)]">
              第 {currentIdx >= 0 ? currentIdx + 1 : 0} / {activeList.length} 篇
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 px-2.5 text-xs"
              disabled={!hasNext}
              onClick={() => void navigateToIndex(currentIdx + 1)}
            >
              下一篇
              <ChevronRight className="h-3.5 w-3.5" />
            </Button>
          </div>

          {/* Center: Optional Screening Bar (ONLY when enableScreeningMode is ON) */}
          {screeningEnabled && detail && (
            <div className="flex items-center gap-3">
              <div className="inline-flex items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-subtle)]/50 p-0.5">
                {SCREENING_STATUS_OPTIONS.map((opt) => {
                  const active = detail.screeningStatus === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => void handleScreenInModal(opt.value)}
                      className={cn(
                        "rounded px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer",
                        active
                          ? "bg-[var(--accent-primary)] text-white shadow-2xs"
                          : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]",
                      )}
                    >
                      {opt.label}({opt.shortcut})
                    </button>
                  );
                })}
              </div>
              <label className="hidden items-center gap-1.5 text-[11px] text-[var(--text-muted)] xl:flex cursor-pointer">
                <Switch
                  checked={autoAdvanceOnScreen}
                  onCheckedChange={setAutoAdvanceOnScreen}
                  aria-label="打标后自动翻下一篇"
                />
                <span>打标后自动翻下一篇</span>
              </label>
            </div>
          )}

          {/* Right: Rerun + External Links + Close */}
          <div className="flex items-center gap-1.5">
            {detail && (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-8 text-xs"
                  disabled={rerunning}
                  onClick={() => void handleRerunSingle()}
                >
                  {rerunning ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" />
                  )}
                  强制重跑 AI
                </Button>
                {detail.doi && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-8 text-xs"
                    onClick={() =>
                      void api.openExternalUrl(`https://doi.org/${detail.doi}`)
                    }
                  >
                    DOI
                    <ExternalLink className="h-3 w-3" />
                  </Button>
                )}
                {detail.pmid && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-8 text-xs"
                    onClick={() =>
                      void api.openExternalUrl(
                        `https://pubmed.ncbi.nlm.nih.gov/${detail.pmid}/`,
                      )
                    }
                  >
                    PubMed
                    <ExternalLink className="h-3 w-3" />
                  </Button>
                )}
              </>
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-8 w-8"
              onClick={() => void handleClose()}
              aria-label="关闭论文详情"
            >
              <X className="h-4 w-4" />
            </Button>
          </div>
        </div>

        {/* ── Two-Column Body (Independent Scrolling) ── */}
        {paperDetailLoading && !detail ? (
          <div className="flex flex-1 items-center justify-center gap-2 text-xs text-[var(--text-muted)]">
            <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-primary)]" />
            正在加载论文详情…
          </div>
        ) : !detail ? (
          <div className="flex flex-1 items-center justify-center text-xs text-[var(--text-muted)]">
            未选择文献
          </div>
        ) : (
          <div className="grid min-h-0 flex-1 grid-cols-1 overflow-hidden lg:grid-cols-12">
            {/* ── Left Column (6 cols): Title, Metadata, Metrics, Bilingual Abstract ── */}
            <div className="min-h-0 space-y-5 overflow-y-auto p-6 lg:col-span-6">
              {/* Titles */}
              <div className="space-y-2">
                <h2 className="text-base font-semibold leading-snug tracking-tight text-[var(--text-primary)]">
                  {detail.title}
                </h2>

                {editingTitleZh ? (
                  <div className="space-y-2 rounded-md border border-[var(--accent-primary)]/40 bg-[var(--bg-subtle)]/50 p-2.5">
                    <Input
                      value={titleZhDraft}
                      onChange={(e) => setTitleZhDraft(e.target.value)}
                      placeholder="输入中文标题译文…"
                      className="text-xs"
                      autoFocus
                    />
                    <div className="flex justify-end gap-1.5">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-7 text-xs"
                        onClick={() => setEditingTitleZh(false)}
                      >
                        取消
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        className="h-7 text-xs"
                        disabled={savingEdit}
                        onClick={() => void handleSaveTitleZh()}
                      >
                        <Check className="h-3 w-3" />
                        保存译文
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="group flex items-start justify-between gap-2 rounded-md bg-[var(--bg-subtle)]/40 px-3 py-2">
                    <div className="min-w-0 flex-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                      {effectiveTitleZh || (
                        <span className="text-[var(--text-muted)]">
                          暂无中文标题译文（点击右侧可手填）
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setTitleZhDraft(effectiveTitleZh ?? "");
                        setEditingTitleZh(true);
                      }}
                      className="shrink-0 rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                      aria-label="编辑中文标题"
                    >
                      <Pencil className="h-3 w-3" />
                    </button>
                  </div>
                )}
              </div>

              {/* Citation Metadata */}
              <div className="space-y-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 p-3.5 text-xs">
                {detail.authors.length > 0 && (
                  <div className="text-[var(--text-secondary)]">
                    <span className="text-[var(--text-muted)]">作者：</span>
                    {detail.authors.join(", ")}
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[var(--text-muted)]">
                  <span>
                    期刊：
                    <strong className="font-medium text-[var(--text-primary)]">
                      {detail.journalFull || detail.journalAbbr || "—"}
                    </strong>
                  </span>
                  {detail.publicationYear && (
                    <span className="font-mono-code">
                      年份：{detail.publicationYear}
                    </span>
                  )}
                  {detail.doi && (
                    <span className="font-mono-code">DOI：{detail.doi}</span>
                  )}
                  {detail.pmid && (
                    <span className="font-mono-code">PMID：{detail.pmid}</span>
                  )}
                  <Badge variant="outline" className="text-[10px]">
                    {formatSourceTypeLabel(detail.sourceType)}
                  </Badge>
                </div>
              </div>

              {/* EasyScholar Journal Metrics */}
              {matchedJournalMetrics &&
                Object.keys(matchedJournalMetrics.metrics).length > 0 && (
                  <div className="space-y-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                      期刊学术指标（EasyScholar）
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {Object.entries(matchedJournalMetrics.metrics).map(
                        ([key, val]) => (
                          <div
                            key={key}
                            className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-subtle)]/50 px-2 py-1 text-[11px]"
                          >
                            <span className="text-[var(--text-muted)]">
                              {getMetricShortLabel(key, metricCatalog)}
                            </span>
                            <span className="font-mono-code font-semibold text-[var(--text-primary)]">
                              {val}
                            </span>
                          </div>
                        ),
                      )}
                    </div>
                  </div>
                )}

              {/* Bilingual Abstract Reader */}
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold">摘要阅读</span>
                  <div className="flex items-center gap-1.5">
                    <div className="inline-flex rounded-md border border-[var(--border-default)] bg-[var(--bg-subtle)]/50 p-0.5 text-[11px]">
                      {(
                        [
                          ["bilingual", "双语对照"],
                          ["original", "原文"],
                          ["zh", "中文译文"],
                        ] as const
                      ).map(([mode, label]) => (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => setAbstractView(mode)}
                          className={cn(
                            "rounded px-2 py-0.5 transition-colors cursor-pointer",
                            abstractView === mode
                              ? "bg-[var(--bg-surface)] font-medium text-[var(--text-primary)] shadow-2xs"
                              : "text-[var(--text-muted)] hover:text-[var(--text-primary)]",
                          )}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-7 px-2 text-[11px]"
                      onClick={() => {
                        setAbstractZhDraft(effectiveAbstractZh ?? "");
                        setEditingAbstractZh(true);
                      }}
                    >
                      <Pencil className="h-3 w-3" />
                      编辑译文
                    </Button>
                  </div>
                </div>

                {editingAbstractZh && (
                  <div className="space-y-2 rounded-lg border border-[var(--accent-primary)]/40 bg-[var(--bg-subtle)]/50 p-3">
                    <Textarea
                      value={abstractZhDraft}
                      onChange={(e) => setAbstractZhDraft(e.target.value)}
                      className="min-h-[120px] text-xs leading-relaxed"
                      placeholder="输入或修订中文摘要译文…"
                    />
                    <div className="flex justify-end gap-1.5">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-7 text-xs"
                        onClick={() => setEditingAbstractZh(false)}
                      >
                        取消
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        className="h-7 text-xs"
                        disabled={savingEdit}
                        onClick={() => void handleSaveAbstractZh()}
                      >
                        <Check className="h-3 w-3" />
                        保存中文摘要
                      </Button>
                    </div>
                  </div>
                )}

                {(abstractView === "bilingual" ||
                  abstractView === "original") && (
                  <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5 text-xs leading-relaxed text-[var(--text-primary)] whitespace-pre-wrap">
                    {detail.abstractText || (
                      <span className="text-[var(--text-muted)]">
                        该文献暂无原文摘要。
                      </span>
                    )}
                  </div>
                )}

                {(abstractView === "bilingual" || abstractView === "zh") && (
                  <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 p-3.5 text-xs leading-relaxed text-[var(--text-secondary)] whitespace-pre-wrap">
                    {effectiveAbstractZh || (
                      <span className="text-[var(--text-muted)]">
                        暂无中文摘要译文（可在批量分析时开启「同步翻译」，或点击右上角手动编辑）。
                      </span>
                    )}
                  </div>
                )}
              </div>

              {/* Collapsible Extra Metadata (Auto-collapses on paper change: L4) */}
              {extraEntries.length > 0 && (
                <div className="rounded-lg border border-[var(--border-subtle)]">
                  <button
                    type="button"
                    onClick={() => setShowExtra((v) => !v)}
                    className="flex w-full items-center justify-between px-3.5 py-2 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]/50 cursor-pointer"
                  >
                    <span>扩展元数据 ({extraEntries.length})</span>
                    {showExtra ? (
                      <ChevronUp className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5" />
                    )}
                  </button>
                  {showExtra && (
                    <div className="space-y-1.5 border-t border-[var(--border-subtle)] px-3.5 py-2.5 text-[11px]">
                      {extraEntries.map(([k, v]) => (
                        <div key={k} className="grid grid-cols-3 gap-2">
                          <span className="truncate font-mono-code text-[var(--text-muted)]">
                            {k}
                          </span>
                          <span className="col-span-2 break-words text-[var(--text-secondary)]">
                            {typeof v === "string" ? v : JSON.stringify(v)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* ── Right Column (6 cols): AI Structured Extraction & Personal Note ── */}
            <div className="min-h-0 space-y-5 overflow-y-auto border-t border-[var(--border-subtle)] bg-[var(--bg-subtle)]/20 p-6 lg:col-span-6 lg:border-l lg:border-t-0">
              {/* Analysis Header */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-semibold">
                    AI 结构化提取结果
                  </span>
                  {detail.reusedFromCache && (
                    <Badge variant="success" className="text-[10px]">
                      跨项目复用·原值
                    </Badge>
                  )}
                  {hasAnyManualEdits && (
                    <Badge variant="outline" className="text-[10px]">
                      已人工修订 (CoW)
                    </Badge>
                  )}
                  {analysis?.modelId && analysis.modelId !== "manual" && (
                    <span className="font-mono-code text-[10px] text-[var(--text-muted)]">
                      {analysis.modelId}
                    </span>
                  )}
                </div>

                {hasAnyManualEdits && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 text-[11px]"
                    disabled={savingEdit}
                    onClick={() => void handleResetEdits()}
                  >
                    <RotateCcw className="h-3 w-3" />
                    还原 AI 原值
                  </Button>
                )}
              </div>

              {analysis?.errorMessage && analysis.status === "failed" && (
                <div className="rounded-md border border-[var(--status-danger)]/35 bg-[var(--status-danger-bg)] p-3 text-xs text-[var(--status-danger)]">
                  上次分析失败：{analysis.errorMessage}
                </div>
              )}

              {/* Structured Template Fields */}
              <div className="space-y-2.5">
                {orderedFieldEntries.map((entry) => {
                  const isEditing = editingFieldKey === entry.key;
                  return (
                    <div
                      key={entry.key}
                      className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs font-semibold text-[var(--text-primary)]">
                            {entry.label}
                          </span>
                          {entry.isEdited && (
                            <Badge variant="outline" className="px-1 py-0 text-[9px]">
                              已修订
                            </Badge>
                          )}
                        </div>
                        {!isEditing && (
                          <button
                            type="button"
                            onClick={() => {
                              setEditingFieldKey(entry.key);
                              setFieldDraft(entry.value);
                            }}
                            className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                            aria-label={`编辑 ${entry.label}`}
                          >
                            <Pencil className="h-3 w-3" />
                          </button>
                        )}
                      </div>

                      {isEditing ? (
                        <div className="mt-2 space-y-2">
                          <Textarea
                            value={fieldDraft}
                            onChange={(e) => setFieldDraft(e.target.value)}
                            className="min-h-[84px] text-xs leading-relaxed"
                            autoFocus
                          />
                          <div className="flex justify-end gap-1.5">
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="h-7 text-xs"
                              onClick={() => setEditingFieldKey(null)}
                            >
                              取消
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              className="h-7 text-xs"
                              disabled={savingEdit}
                              onClick={() => void handleSaveFieldEdit(entry.key)}
                            >
                              <Check className="h-3 w-3" />
                              保存
                            </Button>
                          </div>
                        </div>
                      ) : (
                        <div className="mt-1.5 text-xs leading-relaxed text-[var(--text-secondary)] whitespace-pre-wrap">
                          {entry.value || (
                            <span className="text-[var(--text-muted)]">
                              暂无提取内容（点击右上角铅笔可手动填写）
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Personal Research Note (Auto-saved on switch or close: L4) */}
              <div className="space-y-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-3.5">
                <div className="flex items-center justify-between">
                  <label
                    htmlFor="paper-reader-note"
                    className="text-xs font-semibold"
                  >
                    个人阅读备注
                  </label>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-6 px-2 text-[11px]"
                    disabled={savingNote || noteDraft === savedNoteRef.current}
                    onClick={() => void flushDirtyNote()}
                  >
                    {savingNote ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Save className="h-3 w-3" />
                    )}
                    {noteDraft === savedNoteRef.current ? "已保存" : "保存备注"}
                  </Button>
                </div>
                <Textarea
                  id="paper-reader-note"
                  value={noteDraft}
                  onChange={(e) => {
                    setNoteDraft(e.target.value);
                    noteDraftRef.current = e.target.value;
                  }}
                  onBlur={() => void flushDirtyNote()}
                  placeholder="记录阅读想法、纳入/排除依据或论文引用点（切篇或关闭时自动保存）…"
                  className="min-h-[80px] text-xs leading-relaxed"
                />
              </div>

              {/* Collapsible Raw AI Response (Auto-collapses on paper change: L4) */}
              {analysis?.rawResponse && (
                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                  <button
                    type="button"
                    onClick={() => setShowRawAi((v) => !v)}
                    className="flex w-full items-center justify-between px-3.5 py-2 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]/50 cursor-pointer"
                  >
                    <span>原始 AI 响应 JSON</span>
                    {showRawAi ? (
                      <ChevronUp className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5" />
                    )}
                  </button>
                  {showRawAi && (
                    <pre className="max-h-56 overflow-auto border-t border-[var(--border-subtle)] p-3 font-mono-code text-[11px] leading-relaxed text-[var(--text-secondary)] whitespace-pre-wrap">
                      {analysis.rawResponse}
                    </pre>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
