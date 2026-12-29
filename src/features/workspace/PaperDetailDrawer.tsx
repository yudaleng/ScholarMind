import * as React from "react";
import {
  AlertTriangle,
  Award,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Loader2,
  RotateCcw,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { getMetricShortLabel } from "@/lib/metrics";
import { formatSourceTypeLabel } from "@/lib/quality";
import { api } from "@/lib/tauri";
import type {
  AnalysisDetailDto,
  JournalMetricsDto,
  MetricDefinition,
  ProjectPaperDetailDto,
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
  onForceRerun,
  onRemoveFromProject,
}: PaperDetailDrawerProps) {
  const [showExtra, setShowExtra] = React.useState(false);
  const [showRawAi, setShowRawAi] = React.useState(false);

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
        点击左侧任意文献查看完整题录、期刊指标与 AI 结构化提取结果
      </aside>
    );
  }

  const extraEntries = Object.entries(detail.extraFields ?? {}).filter(
    ([, val]) => val !== null && val !== undefined && String(val).trim() !== "",
  );

  const metricEntries = journalMetrics
    ? Object.entries(journalMetrics.metrics).filter(([, v]) => Boolean(v))
    : [];

  const activeJson =
    analysisDetail?.editedJson ?? analysisDetail?.structuredJson ?? null;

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
              已复用缓存 · 零耗费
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
              onClick={() =>
                void api.openExternalUrl(`https://doi.org/${detail.doi}`)
              }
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

        {/* AI Structured Extraction Result Card */}
        <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)]/30 p-3.5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold">
              <Sparkles className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
              AI 结构化提取结果
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 text-[11px]"
              onClick={() => onForceRerun(detail.paperId)}
            >
              <RotateCcw className="h-3 w-3" />
              强制重跑此篇
            </Button>
          </div>

          {!analysisDetail ? (
            <p className="text-xs text-[var(--text-muted)]">
              尚无绑定当前模板的分析结果，可在顶部点击「开始批量分析」或直接「强制重跑此篇」。
            </p>
          ) : (
            <div className="space-y-2.5">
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

              {analysisDetail.errorMessage && (
                <div className="flex items-start gap-1.5 rounded-md border border-[var(--status-warning)]/30 bg-[var(--status-warning-bg)] px-2.5 py-2 text-[11px] text-[var(--status-warning)]">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{analysisDetail.errorMessage}</span>
                </div>
              )}

              {activeJson && (
                <div className="space-y-2">
                  {(boundTemplate?.fields ?? []).map((f) => {
                    const val = activeJson[f.key];
                    const display =
                      val === null || val === undefined || val === ""
                        ? "未报告 (null)"
                        : Array.isArray(val)
                          ? val.join("；")
                          : String(val);
                    return (
                      <div
                        key={f.key}
                        className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2"
                      >
                        <div className="text-[11px] font-semibold text-[var(--text-secondary)]">
                          {f.label}
                        </div>
                        <div className="mt-1 whitespace-pre-line text-xs leading-relaxed text-[var(--text-primary)]">
                          {display}
                        </div>
                      </div>
                    );
                  })}

                  {/* Render any extra JSON keys not in current bound template */}
                  {Object.entries(activeJson)
                    .filter(
                      ([k]) =>
                        !(boundTemplate?.fields ?? []).some((f) => f.key === k),
                    )
                    .map(([k, val]) => (
                      <div
                        key={k}
                        className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2"
                      >
                        <div className="font-mono-code text-[11px] font-semibold text-[var(--text-muted)]">
                          {k}
                        </div>
                        <div className="mt-1 whitespace-pre-line text-xs text-[var(--text-primary)]">
                          {val === null || val === undefined
                            ? "null"
                            : String(val)}
                        </div>
                      </div>
                    ))}
                </div>
              )}

              {analysisDetail.rawResponse && (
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
