import * as React from "react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Pause,
  Play,
  RotateCcw,
  Terminal,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { formatPauseReason } from "@/lib/metrics";
import { cn } from "@/lib/utils";
import type { BatchProgressSnapshot } from "@/types/ipc";

interface BatchMonitorPanelProps {
  snapshot: BatchProgressSnapshot;
  onPause: () => void;
  onResume: () => void;
  onRetryFailed: (includeUnknownBilled: boolean) => void;
}

export function BatchMonitorPanel({
  snapshot,
  onPause,
  onResume,
  onRetryFailed,
}: BatchMonitorPanelProps) {
  const [showLogs, setShowLogs] = React.useState(false);
  const [includeUnknown, setIncludeUnknown] = React.useState(false);

  const isRunning = snapshot.status === "running";
  const isPaused = snapshot.status === "paused";
  const hasAnyActivity =
    isRunning ||
    isPaused ||
    snapshot.succeededCount > 0 ||
    snapshot.cachedCount > 0 ||
    snapshot.failedCount > 0 ||
    snapshot.unknownBilledCount > 0 ||
    snapshot.logs.length > 0;

  if (!hasAnyActivity) {
    return null;
  }

  const stage1Pct =
    snapshot.metricsTotal > 0
      ? Math.min(
          100,
          Math.round((snapshot.metricsDone / snapshot.metricsTotal) * 100),
        )
      : snapshot.metricsSkipped
        ? 100
        : 0;

  const totalHandled =
    snapshot.succeededCount +
    snapshot.cachedCount +
    snapshot.failedCount +
    snapshot.unknownBilledCount;
  const stage2Denominator = Math.max(snapshot.analysisTotal, totalHandled);
  const stage2Numerator = isRunning ? snapshot.analysisDone : totalHandled;
  const stage2Pct =
    stage2Denominator > 0
      ? Math.min(100, Math.round((stage2Numerator / stage2Denominator) * 100))
      : 0;

  const canRetry =
    !isRunning &&
    (snapshot.failedCount > 0 || snapshot.unknownBilledCount > 0);

  return (
    <Card className="border-[var(--border-default)]">
      <CardContent className="space-y-3 py-3.5">
        {/* Paused / Circuit-break / Sleep Recovery Banner */}
        {isPaused && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--status-warning)]/40 bg-[var(--status-warning-bg)] px-3 py-2 text-xs text-[var(--status-warning)]">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{formatPauseReason(snapshot.pauseReason)}</span>
            </div>
            <Button type="button" size="sm" onClick={onResume}>
              <Play className="h-3.5 w-3.5" />
              一键继续（仅跑未完成）
            </Button>
          </div>
        )}

        {/* Top Summary Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-semibold">两阶段批量分析看板</span>
            <Badge
              variant={
                isRunning
                  ? "default"
                  : isPaused
                    ? "warning"
                    : snapshot.failedCount > 0
                      ? "warning"
                      : "success"
              }
            >
              {isRunning
                ? snapshot.activeStage === "metrics"
                  ? "阶段一：查期刊指标"
                  : "阶段二：并发分析中"
                : isPaused
                  ? "已暂停"
                  : "已完成"}
            </Badge>
            <span className="text-[var(--text-muted)]">
              成功 <strong className="text-[var(--status-success)]">{snapshot.succeededCount}</strong> ·
              缓存复用 <strong className="text-[var(--status-success)]">{snapshot.cachedCount}</strong> ·
              失败 <strong className="text-[var(--status-danger)]">{snapshot.failedCount}</strong>
              {snapshot.unknownBilledCount > 0 && (
                <>
                  {" "}
                  · 结果未知{" "}
                  <strong className="text-[var(--status-warning)]">
                    {snapshot.unknownBilledCount}
                  </strong>
                </>
              )}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono-code text-[11px] text-[var(--text-muted)]">
              Tokens: {(snapshot.totalPromptTokens + snapshot.totalCompletionTokens).toLocaleString()}
              {snapshot.estimatedCostUsd > 0 &&
                ` · ≈ ${snapshot.costCurrency === "USD" ? "$" : snapshot.costCurrency === "CNY" ? "¥" : ""}${snapshot.estimatedCostUsd.toFixed(4)}${snapshot.costCurrency && snapshot.costCurrency !== "USD" && snapshot.costCurrency !== "CNY" ? ` ${snapshot.costCurrency}` : ""}`}
            </span>
            {isRunning && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onPause}
              >
                <Pause className="h-3.5 w-3.5" />
                暂停队列
              </Button>
            )}
          </div>
        </div>

        {/* Dual Progress Bars */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
              <span>阶段一 · EasyScholar 期刊指标</span>
              <span className="font-mono-code">
                {snapshot.metricsSkipped
                  ? "已跳过"
                  : `${snapshot.metricsDone}/${snapshot.metricsTotal} (${stage1Pct}%)`}
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--border-default)]">
              <div
                className="h-full rounded-full bg-[var(--status-success)] transition-[width] duration-200"
                style={{ width: `${stage1Pct}%` }}
              />
            </div>
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
              <span className="truncate max-w-[240px]">
                阶段二 · AI 结构化提取
                {snapshot.currentPaperTitle
                  ? `：${snapshot.currentPaperTitle}`
                  : ""}
              </span>
              <span className="font-mono-code">
                {stage2Numerator}/{stage2Denominator} ({stage2Pct}%)
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--border-default)]">
              <div
                className="h-full rounded-full bg-[var(--accent-primary)] transition-[width] duration-200"
                style={{ width: `${stage2Pct}%` }}
              />
            </div>
          </div>
        </div>

        {/* Top Failure Reasons & One-Click Retry */}
        {canRetry && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 px-3 py-2 text-xs">
            <div className="space-y-0.5">
              {snapshot.topFailureReasons.length > 0 ? (
                snapshot.topFailureReasons.map((r) => (
                  <div
                    key={r.reason}
                    className="text-[11px] text-[var(--status-danger)]"
                  >
                    [{r.count} 篇] {r.reason}
                  </div>
                ))
              ) : (
                <span className="text-[11px] text-[var(--status-warning)]">
                  存在 {snapshot.unknownBilledCount} 篇超时/中断的「结果未知·可能已计费」文献
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3">
              {snapshot.unknownBilledCount > 0 && (
                <label className="flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)] cursor-pointer">
                  <Switch
                    checked={includeUnknown}
                    onCheckedChange={setIncludeUnknown}
                  />
                  包含结果未知篇 ({snapshot.unknownBilledCount})
                </label>
              )}
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => onRetryFailed(includeUnknown)}
              >
                <RotateCcw className="h-3.5 w-3.5" />
                一键重跑失败篇
              </Button>
            </div>
          </div>
        )}

        {/* Collapsible 200-entry Log Stream */}
        {snapshot.logs.length > 0 && (
          <div className="rounded-md border border-[var(--border-subtle)]">
            <button
              type="button"
              onClick={() => setShowLogs((v) => !v)}
              className="flex w-full items-center justify-between px-3 py-1.5 text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <span className="flex items-center gap-1.5">
                <Terminal className="h-3.5 w-3.5" />
                运行日志（最近 {snapshot.logs.length} 条）
              </span>
              {showLogs ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
            </button>
            {showLogs && (
              <div className="font-mono-code max-h-44 space-y-1 overflow-y-auto border-t border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 p-2.5 text-[10px]">
                {snapshot.logs.slice().reverse().map((log, idx) => (
                  <div
                    key={`${log.timestamp}-${idx}`}
                    className={cn(
                      "leading-relaxed",
                      log.level === "error"
                        ? "text-[var(--status-danger)]"
                        : log.level === "warn"
                          ? "text-[var(--status-warning)]"
                          : "text-[var(--text-secondary)]",
                    )}
                  >
                    <span className="text-[var(--text-muted)]">
                      [{new Date(log.timestamp).toLocaleTimeString()}]
                    </span>{" "}
                    [{log.stage}] {log.message}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
