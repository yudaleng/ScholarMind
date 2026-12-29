import * as React from "react";
import { Check, Search, Sparkles } from "lucide-react";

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
import {
  getRecommendedMetricKeys,
  groupMetricsByCategory,
} from "@/lib/metrics";
import { cn, extractErrorMessage } from "@/lib/utils";
import type { MetricDefinition } from "@/types/ipc";

interface MetricsPickerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  catalog: MetricDefinition[];
  selected: string[];
  onSave: (selectedMetrics: string[]) => Promise<void>;
}

export function MetricsPickerDialog({
  open,
  onOpenChange,
  catalog,
  selected,
  onSave,
}: MetricsPickerDialogProps) {
  const [draft, setDraft] = React.useState<string[]>(selected);
  const [search, setSearch] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const [saveError, setSaveError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (open) {
      setDraft(selected);
      setSearch("");
      setSaveError(null);
    }
  }, [open, selected]);

  const groups = React.useMemo(
    () => groupMetricsByCategory(catalog, search),
    [catalog, search],
  );

  const toggleKey = (key: string) => {
    setDraft((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key],
    );
  };

  const handleSave = async () => {
    setSaving(true);
    setSaveError(null);
    try {
      await onSave(draft);
      onOpenChange(false);
    } catch (err) {
      // M8: Keep dialog open and show error message on failure
      setSaveError(extractErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>EasyScholar 期刊指标选择（全部 {catalog.length} 项）</DialogTitle>
          <DialogDescription>
            涵盖 13 国际标准、7 中国标准、2 国内核心及 19 所高校认定（含西电 xdu），本地缓存 1 年，批查按期刊去重并限速 ≤2 req/s。
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="relative min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
            <Input
              className="h-8 pl-8 text-xs"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索指标名或高校代码（如 sciif / ccf / xdu / 西电）…"
            />
          </div>
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              variant="soft"
              size="sm"
              onClick={() => setDraft(getRecommendedMetricKeys(catalog))}
            >
              <Sparkles className="h-3 w-3" />
              推荐配置 (6)
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setDraft(catalog.map((m) => m.key))}
            >
              全选 ({catalog.length})
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setDraft([])}
            >
              清空
            </Button>
          </div>
        </div>

        <div className="max-h-[48vh] space-y-4 overflow-y-auto pr-1">
          {groups.map((group) => (
            <div key={group.category} className="space-y-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-secondary)]">
                <span>{group.categoryLabel}</span>
                <Badge variant="outline">{group.items.length}</Badge>
              </div>
              <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                {group.items.map((item) => {
                  const checked = draft.includes(item.key);
                  return (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => toggleKey(item.key)}
                      className={cn(
                        "flex items-center justify-between gap-2 rounded-md border px-2.5 py-2 text-left text-xs transition-colors cursor-pointer",
                        checked
                          ? "border-[var(--accent-primary)] bg-[var(--accent-soft)]/60 text-[var(--text-primary)]"
                          : "border-[var(--border-default)] hover:bg-[var(--bg-hover)]/50",
                      )}
                    >
                      <div className="min-w-0">
                        <div className="truncate font-medium">{item.label}</div>
                        <div className="font-mono-code text-[10px] text-[var(--text-muted)]">
                          {item.key}
                        </div>
                      </div>
                      <span
                        className={cn(
                          "flex h-4 w-4 shrink-0 items-center justify-center rounded border",
                          checked
                            ? "border-[var(--accent-primary)] bg-[var(--accent-primary)] text-white"
                            : "border-[var(--border-strong)]",
                        )}
                      >
                        {checked && <Check className="h-3 w-3" />}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>

        {saveError && (
          <div className="rounded-md border border-[var(--status-danger)]/35 bg-[var(--status-danger-bg)] px-3 py-2 text-xs text-[var(--status-danger)]">
            保存失败：{saveError}
          </div>
        )}

        <DialogFooter className="items-center justify-between sm:justify-between">
          <span className="text-xs text-[var(--text-muted)]">
            已勾选 <strong>{draft.length}</strong> 项指标
          </span>
          <div className="flex gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
            >
              取消
            </Button>
            <Button
              type="button"
              disabled={saving}
              onClick={() => void handleSave()}
            >
              {saving ? "保存中…" : "保存项目指标配置"}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
