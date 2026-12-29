import * as React from "react";
import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  Play,
  Sparkles,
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
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { api } from "@/lib/tauri";
import { extractErrorMessage } from "@/lib/utils";
import type {
  BatchAnalysisOptions,
  BatchPreparationSummary,
} from "@/types/ipc";

interface BatchConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  onConfirmStart: (options: BatchAnalysisOptions) => Promise<void>;
  onGoToSettings: () => void;
}

export function BatchConfirmDialog({
  open,
  onOpenChange,
  projectId,
  onConfirmStart,
  onGoToSettings,
}: BatchConfirmDialogProps) {
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [prep, setPrep] = React.useState<BatchPreparationSummary | null>(null);

  const [concurrency, setConcurrency] = React.useState(2);
  const [includeEasyScholar, setIncludeEasyScholar] = React.useState(true);
  const [includeTranslation, setIncludeTranslation] = React.useState(true);
  const [rerunMissingTranslation, setRerunMissingTranslation] =
    React.useState(false);
  const [starting, setStarting] = React.useState(false);

  const loadPreparation = React.useCallback(
    async (
      opts?: { includeTranslation?: boolean; rerunMissingTranslation?: boolean },
      initControls = false,
    ) => {
      setLoading(true);
      setError(null);
      try {
        const res = await api.prepareBatchAnalysis(projectId, opts);
        setPrep(res);
        if (initControls) {
          setConcurrency(res.defaultConcurrency);
          setIncludeEasyScholar(res.hasEasyscholarKey);
          setIncludeTranslation(res.includeTranslation);
          setRerunMissingTranslation(false);
        }
      } catch (err) {
        setError(extractErrorMessage(err));
      } finally {
        setLoading(false);
      }
    },
    [projectId],
  );

  React.useEffect(() => {
    if (!open || !projectId) return;
    void loadPreparation(undefined, true);
  }, [open, projectId, loadPreparation]);

  const handleToggleTranslation = (checked: boolean) => {
    setIncludeTranslation(checked);
    const nextRerun = checked ? rerunMissingTranslation : false;
    if (!checked) setRerunMissingTranslation(false);
    void loadPreparation(
      { includeTranslation: checked, rerunMissingTranslation: nextRerun },
      false,
    );
  };

  const handleToggleRerunMissingTranslation = (checked: boolean) => {
    setRerunMissingTranslation(checked);
    void loadPreparation(
      { includeTranslation, rerunMissingTranslation: checked },
      false,
    );
  };

  const handleConfirm = async () => {
    setStarting(true);
    try {
      await onConfirmStart({
        concurrency: Math.min(10, Math.max(1, concurrency)),
        includeEasyscholar: includeEasyScholar,
        includeTranslation,
        rerunMissingTranslation: includeTranslation && rerunMissingTranslation,
      });
      onOpenChange(false);
    } finally {
      setStarting(false);
    }
  };

  const currencySymbol = prep?.costCurrency === "USD" ? "$" : "¥";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>开跑前防呆核对与费用预估</DialogTitle>
          <DialogDescription>
            已自动剔除已成功与跨项目同模板缓存命中篇目，仅对未完成篇目调用模型；结果未知篇默认跳过防止重复计费。
          </DialogDescription>
        </DialogHeader>

        {loading ? (
          <div className="flex items-center justify-center py-10 text-xs text-[var(--text-muted)]">
            <Loader2 className="mr-2 h-4 w-4 animate-spin text-[var(--accent-primary)]" />
            正在扫描缓存命中与估算 Token…
          </div>
        ) : error ? (
          <div className="rounded-md border border-[var(--status-danger)]/40 bg-[var(--status-danger-bg)] p-3 text-xs text-[var(--status-danger)]">
            {error}
          </div>
        ) : prep ? (
          <div className="space-y-4">
            {/* Counts Summary */}
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <MiniStat label="项目总篇数" value={prep.totalPapers} />
              <MiniStat
                label="已成功免跑"
                value={prep.alreadySucceeded}
                tone="success"
              />
              <MiniStat
                label="跨项目缓存免跑"
                value={prep.crossProjectCacheHits}
                tone="success"
              />
              <MiniStat
                label="本次需调模型"
                value={prep.pendingToRun}
                tone="accent"
              />
            </div>

            {prep.unknownBilledSkipped > 0 && (
              <div className="rounded-md border border-[var(--status-warning)]/30 bg-[var(--status-warning-bg)] px-3 py-2 text-xs text-[var(--status-warning)]">
                有 <strong>{prep.unknownBilledSkipped}</strong> 篇处于「结果未知·可能已计费」状态，本次将自动跳过；如需重跑可在面板点击「重跑失败篇」并勾选包含结果未知篇。
              </div>
            )}

            {/* Token & Cost Estimate */}
            <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)]/50 p-3.5 text-xs space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[var(--text-muted)]">预估 Token 用量</span>
                <span className="font-mono-code font-medium">
                  输入 ~{prep.estimatedPromptTokens.toLocaleString()} · 输出 ~
                  {prep.estimatedCompletionTokens.toLocaleString()}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[var(--text-muted)]">预估参考费用</span>
                <span className="font-mono-code font-semibold text-[var(--text-primary)]">
                  {prep.estimatedCost === null
                    ? "该模型未配置参考单价"
                    : prep.estimatedCost === 0
                      ? "免费 (¥0.00)"
                      : `${currencySymbol}${prep.estimatedCost.toFixed(4)}`}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[var(--text-muted)]">待查询新期刊（无有效缓存）</span>
                <span>{prep.uncachedUniqueJournals} 种唯一期刊</span>
              </div>
            </div>

            {/* Readiness Checks */}
            <div className="space-y-1.5">
              {prep.checks.map((chk) => (
                <div
                  key={chk.key}
                  className="flex items-start justify-between gap-2 rounded-md border border-[var(--border-subtle)] px-3 py-2 text-xs"
                >
                  <div className="flex items-start gap-2">
                    {chk.ok ? (
                      <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--status-success)]" />
                    ) : (
                      <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--status-warning)]" />
                    )}
                    <div>
                      <span className="font-medium">{chk.label}：</span>
                      <span className="text-[var(--text-muted)]">
                        {chk.detail}
                      </span>
                    </div>
                  </div>
                </div>
              ))}
            </div>

            {/* Runtime Options */}
            <div className="space-y-3 rounded-lg border border-[var(--border-default)] px-3.5 py-3">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-2">
                  <Label htmlFor="batch-concurrency-input">并发数 (1–10)</Label>
                  <Input
                    id="batch-concurrency-input"
                    type="number"
                    min={1}
                    max={10}
                    value={concurrency}
                    onChange={(e) => setConcurrency(Number(e.target.value) || 2)}
                    className="h-7 w-16 text-xs"
                  />
                </div>

                <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer">
                  <Switch
                    checked={includeEasyScholar}
                    onCheckedChange={setIncludeEasyScholar}
                    disabled={!prep.hasEasyscholarKey}
                  />
                  <span>
                    阶段一查询 EasyScholar 指标
                    {!prep.hasEasyscholarKey && (
                      <Badge variant="outline" className="ml-1.5 text-[10px]">
                        未配 Key 自动跳过
                      </Badge>
                    )}
                  </span>
                </label>
              </div>

              <div className="border-t border-[var(--border-subtle)] pt-2.5 space-y-2">
                <label className="flex items-start justify-between gap-3 text-xs cursor-pointer">
                  <div className="space-y-0.5">
                    <div className="font-medium text-[var(--text-primary)]">
                      同步翻译标题与摘要（中文）
                    </div>
                    <p className="text-[11px] text-[var(--text-muted)]">
                      与 AI 结构化提取在同一次请求中完成，不增加额外请求次数（自动将最大输出调高至 4096 Token 防截断）。
                    </p>
                  </div>
                  <Switch
                    checked={includeTranslation}
                    onCheckedChange={handleToggleTranslation}
                    aria-label="同步翻译标题与摘要（中文）"
                  />
                </label>

                {includeTranslation && prep.missingTranslationCount > 0 && (
                  <label className="flex items-center gap-2 rounded-md bg-[var(--bg-subtle)]/60 px-2.5 py-1.5 text-[11px] text-[var(--text-secondary)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={rerunMissingTranslation}
                      onChange={(e) =>
                        handleToggleRerunMissingTranslation(e.target.checked)
                      }
                      className="h-3.5 w-3.5 accent-[var(--accent-primary)]"
                    />
                    <span>
                      为 <strong>{prep.missingTranslationCount}</strong> 篇已有旧分析但尚无译文的文献补跑标题与摘要翻译（仅本项目生效，不篡改他项快照）
                    </span>
                  </label>
                )}
              </div>
            </div>
          </div>
        ) : null}

        <DialogFooter>
          {prep && !prep.canStart && (
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                onOpenChange(false);
                onGoToSettings();
              }}
            >
              前往设置完善模型/密钥
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
          >
            取消
          </Button>
          <Button
            type="button"
            disabled={!prep?.canStart || starting}
            onClick={() => void handleConfirm()}
          >
            {starting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : prep && prep.pendingToRun === 0 && prep.crossProjectCacheHits > 0 ? (
              <Sparkles className="h-3.5 w-3.5" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
            {prep && prep.pendingToRun === 0
              ? "绑定缓存并完成"
              : `确认启动（待跑 ${prep?.pendingToRun ?? 0} 篇）`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function MiniStat({
  label,
  value,
  tone = "default",
}: {
  label: string;
  value: number;
  tone?: "default" | "success" | "accent";
}) {
  return (
    <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 px-3 py-2">
      <div className="text-[11px] text-[var(--text-muted)]">{label}</div>
      <div
        className={
          tone === "success"
            ? "mt-0.5 text-base font-semibold text-[var(--status-success)]"
            : tone === "accent"
              ? "mt-0.5 text-base font-semibold text-[var(--accent-primary)]"
              : "mt-0.5 text-base font-semibold"
        }
      >
        {value}
      </div>
    </div>
  );
}
