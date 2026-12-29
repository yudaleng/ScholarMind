import * as React from "react";
import { Check, Copy, FileCode2, Info, Sparkles } from "lucide-react";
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
import { Separator } from "@/components/ui/separator";
import { useToast } from "@/components/ui/toast";
import { buildTemplateSystemPrompt } from "@/lib/prompt";
import { cn } from "@/lib/utils";
import { useAppStore } from "@/stores/useAppStore";

export function TemplatesPage() {
  const { t } = useTranslation();
  const { templates } = useAppStore();
  const { pushToast } = useToast();

  const [selectedId, setSelectedId] = React.useState<string>(
    () => templates[0]?.id ?? "",
  );
  const [copied, setCopied] = React.useState(false);

  React.useEffect(() => {
    if (!selectedId && templates[0]) {
      setSelectedId(templates[0].id);
    }
  }, [templates, selectedId]);

  const activeTemplate =
    templates.find((item) => item.id === selectedId) ?? templates[0] ?? null;

  const systemPrompt = React.useMemo(
    () => (activeTemplate ? buildTemplateSystemPrompt(activeTemplate) : ""),
    [activeTemplate],
  );

  const handleCopyPrompt = async () => {
    if (!systemPrompt) return;
    try {
      await navigator.clipboard.writeText(systemPrompt);
      setCopied(true);
      pushToast({ title: t("templates.copied"), variant: "success" });
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      pushToast({ title: "复制失败，请手动选中复制", variant: "error" });
    }
  };

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight">
            {t("templates.title")}
          </h1>
          <p className="mt-0.5 text-xs text-[var(--text-muted)]">
            {t("templates.subtitle")}
          </p>
        </div>
        <Badge variant="outline">
          <Sparkles className="h-3 w-3" />
          已内置 {templates.length} 套科研模板
        </Badge>
      </div>

      <div className="flex items-center gap-2 rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)]/70 px-3.5 py-2.5 text-xs text-[var(--text-secondary)]">
        <Info className="h-4 w-4 shrink-0 text-[var(--accent-primary)]" />
        <span>{t("templates.readonlyNotice")}</span>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[290px_minmax(0,1fr)]">
        {/* Template List */}
        <div className="space-y-2">
          {templates.map((tpl) => {
            const active = tpl.id === activeTemplate?.id;
            return (
              <button
                key={tpl.id}
                type="button"
                onClick={() => setSelectedId(tpl.id)}
                className={cn(
                  "w-full rounded-lg border p-3.5 text-left transition-colors cursor-pointer",
                  active
                    ? "border-[var(--accent-primary)] bg-[var(--accent-soft)]/60"
                    : "border-[var(--border-default)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)]/60",
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                    {tpl.name}
                  </span>
                  {tpl.isBuiltin && (
                    <Badge variant="default">{t("templates.builtinBadge")}</Badge>
                  )}
                </div>
                <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--text-muted)] line-clamp-2">
                  {tpl.description}
                </p>
                <div className="mt-2 flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                  <span className="font-mono-code">{tpl.slug}</span>
                  <span>
                    v{tpl.version} · {tpl.fields.length} 字段
                  </span>
                </div>
              </button>
            );
          })}
        </div>

        {/* Template Details + Prompt Preview */}
        {activeTemplate && (
          <div className="space-y-4">
            <Card>
              <CardHeader>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <CardTitle>{activeTemplate.name}</CardTitle>
                    <Badge variant="outline" className="font-mono-code">
                      {activeTemplate.slug} · v{activeTemplate.version}
                    </Badge>
                  </div>
                  <Badge variant="secondary">
                    输出语言：{activeTemplate.outputLanguage}
                  </Badge>
                </div>
                <CardDescription>{activeTemplate.description}</CardDescription>
              </CardHeader>

              <CardContent className="space-y-4">
                <div>
                  <h4 className="mb-2 text-xs font-semibold text-[var(--text-secondary)]">
                    {t("templates.fieldsHeading")}（{activeTemplate.fields.length}）
                  </h4>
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
                        {activeTemplate.fields.map((field) => (
                          <tr key={field.key}>
                            <td className="whitespace-nowrap px-3 py-2.5 font-medium text-[var(--text-primary)]">
                              <div className="flex items-center gap-1.5">
                                <span>{field.label}</span>
                                <Badge
                                  variant={field.required ? "default" : "outline"}
                                >
                                  {field.required
                                    ? t("templates.required")
                                    : t("templates.optional")}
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
                </div>

                {activeTemplate.customInstructions && (
                  <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 p-3">
                    <div className="text-[11px] font-semibold text-[var(--text-secondary)]">
                      模板补充约束指令
                    </div>
                    <p className="mt-1 text-xs leading-relaxed text-[var(--text-muted)]">
                      {activeTemplate.customInstructions}
                    </p>
                  </div>
                )}

                <Separator />

                <div>
                  <div className="mb-2 flex items-center justify-between">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-secondary)]">
                      <FileCode2 className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                      {t("templates.promptHeading")}
                    </div>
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
                  <pre className="font-mono-code max-h-80 overflow-auto whitespace-pre-wrap rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)] p-3.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                    {systemPrompt}
                  </pre>
                </div>
              </CardContent>
            </Card>
          </div>
        )}
      </div>
    </div>
  );
}
