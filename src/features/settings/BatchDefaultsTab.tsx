import * as React from "react";

import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";
import { extractErrorMessage } from "@/lib/utils";
import { useAppStore } from "@/stores/useAppStore";

export function BatchDefaultsTab() {
  const { settings, updateSettings } = useAppStore();
  const { pushToast } = useToast();

  const [concurrency, setConcurrency] = React.useState(
    String(settings.defaultConcurrency),
  );
  const [timeoutSecs, setTimeoutSecs] = React.useState(
    String(settings.defaultTimeoutSecs),
  );
  const [downloadLimit, setDownloadLimit] = React.useState(
    String(settings.defaultDownloadLimit),
  );
  const [includeTranslation, setIncludeTranslation] = React.useState(
    settings.includeTranslationInAnalysis ?? true,
  );
  const [enableScreeningMode, setEnableScreeningMode] = React.useState(
    settings.enableScreeningMode ?? false,
  );
  const [saving, setSaving] = React.useState(false);

  React.useEffect(() => {
    setConcurrency(String(settings.defaultConcurrency));
    setTimeoutSecs(String(settings.defaultTimeoutSecs));
    setDownloadLimit(String(settings.defaultDownloadLimit));
    setIncludeTranslation(settings.includeTranslationInAnalysis ?? true);
    setEnableScreeningMode(settings.enableScreeningMode ?? false);
  }, [settings]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await updateSettings({
        defaultConcurrency: Math.min(10, Math.max(1, Number(concurrency) || 2)),
        defaultTimeoutSecs: Math.min(600, Math.max(15, Number(timeoutSecs) || 90)),
        defaultDownloadLimit: Math.min(
          5000,
          Math.max(1, Number(downloadLimit) || 20),
        ),
        includeTranslationInAnalysis: includeTranslation,
        enableScreeningMode,
      });
      pushToast({
        title: "分析与审阅偏好已保存",
        variant: "success",
      });
    } catch (err) {
      pushToast({
        title: "保存失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={(e) => void handleSave(e)} className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>批量调度与检索默认参数</CardTitle>
          <CardDescription>
            新建项目时的初始默认值；运行前均可在项目内按需覆盖调整。
          </CardDescription>
        </CardHeader>
        <CardContent className="grid grid-cols-1 gap-5 sm:grid-cols-3">
          <div className="space-y-1.5">
            <Label htmlFor="default-concurrency">默认分析并发数 (1–10)</Label>
            <Input
              id="default-concurrency"
              type="number"
              min={1}
              max={10}
              value={concurrency}
              onChange={(e) => setConcurrency(e.target.value)}
            />
            <p className="text-[11px] text-[var(--text-muted)]">
              推荐 2–3，避免免费或低配额模型频繁触发 429 限流。
            </p>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="default-timeout">单篇请求超时（秒）</Label>
            <Input
              id="default-timeout"
              type="number"
              min={15}
              max={600}
              value={timeoutSecs}
              onChange={(e) => setTimeoutSecs(e.target.value)}
            />
            <p className="text-[11px] text-[var(--text-muted)]">
              默认 90 秒；超时未回包将标记为「结果未知」防重复计费。
            </p>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="default-limit">PubMed 默认下载上限</Label>
            <Input
              id="default-limit"
              type="number"
              min={1}
              max={5000}
              value={downloadLimit}
              onChange={(e) => setDownloadLimit(e.target.value)}
            />
            <p className="text-[11px] text-[var(--text-muted)]">
              默认 20 篇，兼顾试跑速度与配额可控。
            </p>
          </div>

          <div className="sm:col-span-3 flex items-center justify-between gap-4 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 px-3.5 py-3">
            <div className="space-y-0.5">
              <div className="text-xs font-medium text-[var(--text-primary)]">
                AI 分析时同步翻译标题与摘要（中文）
              </div>
              <p className="text-[11px] text-[var(--text-muted)]">
                默认开启。与结构化字段提取在同一次模型请求中联合完成，不增加额外请求次数（自动将输出上限提升至 4096 Token 防截断）。
              </p>
            </div>
            <Switch
              checked={includeTranslation}
              onCheckedChange={setIncludeTranslation}
              aria-label="AI 分析时同步翻译标题与摘要"
            />
          </div>

          <div className="sm:col-span-3 flex items-center justify-between gap-4 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 px-3.5 py-3">
            <div className="space-y-0.5">
              <div className="text-xs font-medium text-[var(--text-primary)]">
                启用文献初筛模式（纳入 / 排除 / 待定）
              </div>
              <p className="text-[11px] text-[var(--text-muted)]">
                默认关闭，适合直接阅读文献与导出结构化表格；需要系统综述 PRISMA 初筛时，可在此或论文表格右上角随时开启，显示初筛列、计数筛选栏与 1/2/3/0 快捷键。
              </p>
            </div>
            <Switch
              checked={enableScreeningMode}
              onCheckedChange={setEnableScreeningMode}
              aria-label="启用文献初筛模式"
            />
          </div>
        </CardContent>
      </Card>

      <div className="flex justify-end">
        <Button type="submit" disabled={saving}>
          {saving ? "保存中…" : "保存默认参数"}
        </Button>
      </div>
    </form>
  );
}
