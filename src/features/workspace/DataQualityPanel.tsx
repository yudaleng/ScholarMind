import * as React from "react";
import { Activity, ChevronDown, ChevronUp, Sparkles } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import {
  buildQualityMetricRows,
  formatSourceTypeLabel,
  getQualityGrade,
} from "@/lib/quality";
import { cn } from "@/lib/utils";
import type { DataQualityAudit } from "@/types/ipc";

export function DataQualityPanel({ audit }: { audit: DataQualityAudit }) {
  const [expanded, setExpanded] = React.useState(true);
  const rows = buildQualityMetricRows(audit);
  const grade = getQualityGrade(audit.overallCompleteness);
  const sources = Object.entries(audit.sourceBreakdown);

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex items-center gap-2 text-left cursor-pointer"
        >
          <Activity className="h-4 w-4 text-[var(--accent-primary)]" />
          <span className="text-xs font-semibold">数据质量体检面板</span>
          <Badge variant={grade.variant}>
            综合完整度 {audit.overallCompleteness.toFixed(0)}% · {grade.label}
          </Badge>
          {audit.reusedCacheCount > 0 && (
            <Badge variant="success">
              <Sparkles className="h-3 w-3" />
              跨项目复用缓存 {audit.reusedCacheCount} 篇
            </Badge>
          )}
        </button>

        <div className="flex items-center gap-2">
          {sources.map(([src, count]) => (
            <Badge key={src} variant="outline" className="text-[10px]">
              {formatSourceTypeLabel(src)}: {count}
            </Badge>
          ))}
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
            aria-label={expanded ? "折叠体检面板" : "展开体检面板"}
          >
            {expanded ? (
              <ChevronUp className="h-4 w-4" />
            ) : (
              <ChevronDown className="h-4 w-4" />
            )}
          </button>
        </div>
      </div>

      {expanded && (
        <CardContent className="border-t border-[var(--border-subtle)] pt-3 pb-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-5">
            {rows.map((row) => (
              <div
                key={row.key}
                className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 px-3 py-2"
              >
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-medium text-[var(--text-primary)]">
                    {row.label}
                  </span>
                  <span className="font-mono-code font-semibold text-[var(--text-secondary)]">
                    {row.rate.toFixed(0)}%
                  </span>
                </div>
                <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--border-default)]">
                  <div
                    className={cn(
                      "h-full rounded-full transition-[width] duration-300",
                      row.rate >= 90
                        ? "bg-[var(--status-success)]"
                        : row.rate >= 60
                          ? "bg-[var(--accent-primary)]"
                          : "bg-[var(--status-warning)]",
                    )}
                    style={{ width: `${Math.min(100, Math.max(0, row.rate))}%` }}
                  />
                </div>
                <div className="mt-1 flex items-center justify-between text-[10px] text-[var(--text-muted)]">
                  <span>完整 {row.covered}</span>
                  <span>缺失 {row.missing}</span>
                </div>
              </div>
            ))}
          </div>
        </CardContent>
      )}
    </Card>
  );
}
