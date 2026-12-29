import * as React from "react";
import {
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Loader2,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { formatSourceTypeLabel } from "@/lib/quality";
import { api } from "@/lib/tauri";
import type { ProjectPaperDetailDto } from "@/types/ipc";

interface PaperDetailDrawerProps {
  detail: ProjectPaperDetailDto | null;
  loading: boolean;
  onClose: () => void;
  onRemoveFromProject: (paperId: string) => void;
}

export function PaperDetailDrawer({
  detail,
  loading,
  onClose,
  onRemoveFromProject,
}: PaperDetailDrawerProps) {
  const [showExtra, setShowExtra] = React.useState(false);

  if (loading) {
    return (
      <aside className="flex h-full flex-col items-center justify-center rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-6 text-xs text-[var(--text-muted)]">
        <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-primary)]" />
        <span className="mt-2">正在加载题录详情…</span>
      </aside>
    );
  }

  if (!detail) {
    return (
      <aside className="flex h-full flex-col items-center justify-center rounded-lg border border-dashed border-[var(--border-default)] bg-[var(--bg-surface)]/50 p-6 text-center text-xs text-[var(--text-muted)]">
        点击左侧任意文献查看完整题录、结构化摘要、关键词与扩展字段
      </aside>
    );
  }

  const extraEntries = Object.entries(detail.extraFields ?? {}).filter(
    ([, val]) => val !== null && val !== undefined && String(val).trim() !== "",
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
              该文献暂无摘要（M3 批量分析将自动启用无摘要题录兜底策略，不臆造结论）。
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

        {/* Analysis Summary */}
        {detail.analysisSummary && (
          <div className="rounded-md border border-[var(--status-success)]/30 bg-[var(--status-success-bg)] p-3 text-xs">
            <div className="font-medium text-[var(--status-success)]">
              已绑定同模板 AI 分析结果（{detail.analysisSummary.status}）
            </div>
            <div className="font-mono-code mt-0.5 text-[11px] text-[var(--text-secondary)]">
              模型：{detail.analysisSummary.modelId} · 模板 v
              {detail.analysisSummary.templateVersion}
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
