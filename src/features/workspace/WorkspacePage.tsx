import {
  ArrowRight,
  BookOpen,
  CheckCircle2,
  Cpu,
  Database,
  KeyRound,
  Layers,
  ShieldCheck,
  Sparkles,
  AlertCircle,
} from "lucide-react";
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
import { useAppStore } from "@/stores/useAppStore";

export function WorkspacePage() {
  const { t } = useTranslation();
  const {
    settings,
    secretBackend,
    providers,
    templates,
    counts,
    setActiveSection,
    openSettingsTab,
    setOnboardingOpen,
  } = useAppStore();

  const queryProvider = providers.find(
    (p) => p.id === settings.queryGenerationSlot?.providerId,
  );
  const batchProvider = providers.find(
    (p) => p.id === settings.batchAnalysisSlot?.providerId,
  );

  const readinessItems = [
    {
      label: "AI 接入商与安全密钥",
      ready: providers.some((p) => !p.requiresApiKey || p.hasApiKey),
      detail:
        providers.length > 0
          ? `已配置 ${providers.length} 个接入商`
          : "尚未添加 AI 接入商",
      action: () => openSettingsTab("providers"),
    },
    {
      label: "检索式生成模型槽位",
      ready: Boolean(settings.queryGenerationSlot),
      detail: settings.queryGenerationSlot
        ? `${queryProvider?.name ?? "已绑定"} · ${settings.queryGenerationSlot.modelId}`
        : "未选定检索式生成模型",
      action: () => openSettingsTab("slots"),
    },
    {
      label: "批量文献分析模型槽位",
      ready: Boolean(settings.batchAnalysisSlot),
      detail: settings.batchAnalysisSlot
        ? `${batchProvider?.name ?? "已绑定"} · ${settings.batchAnalysisSlot.modelId}`
        : "未选定批量分析模型",
      action: () => openSettingsTab("slots"),
    },
    {
      label: "PubMed & EasyScholar 数据源",
      ready: Boolean(settings.pubmedEmail),
      detail: [
        settings.pubmedEmail ? `邮箱：${settings.pubmedEmail}` : "未填 PubMed 邮箱",
        settings.hasNcbiApiKey ? "NCBI Key 已存" : "匿名 3 req/s",
        settings.hasEasyscholarKey ? "EasyScholar 已存" : "EasyScholar 未配",
      ].join(" · "),
      action: () => openSettingsTab("datasources"),
    },
  ];

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight">
            {t("workspace.title")}
          </h1>
          <p className="mt-0.5 text-xs text-[var(--text-muted)]">
            {t("workspace.subtitle")}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => setOnboardingOpen(true)}
          >
            <Sparkles className="h-3.5 w-3.5" />
            {t("workspace.openWizard")}
          </Button>
          <Button size="sm" onClick={() => openSettingsTab("providers")}>
            {t("workspace.configureNow")}
          </Button>
        </div>
      </div>

      {/* Key Metric Strip */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <MetricCard
          icon={<Layers className="h-4 w-4 text-[var(--accent-primary)]" />}
          label="文献项目"
          value={String(counts.projects)}
          hint="M2 开放新建与切换"
        />
        <MetricCard
          icon={<Database className="h-4 w-4 text-[var(--accent-primary)]" />}
          label="全局文献主库"
          value={String(counts.papers)}
          hint="UUIDv7 · 三层去重就绪"
        />
        <MetricCard
          icon={<BookOpen className="h-4 w-4 text-[var(--accent-primary)]" />}
          label="内置科研模板"
          value={String(templates.length)}
          hint="精读 / PICO / 综述初筛"
        />
        <MetricCard
          icon={<ShieldCheck className="h-4 w-4 text-[var(--status-success)]" />}
          label="密钥存储后端"
          value={
            secretBackend?.activeBackend === "os_keychain"
              ? "系统钥匙串"
              : "加密保险箱"
          }
          hint="零明文落盘"
        />
      </div>

      {/* Main Foundation Readiness Card */}
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between gap-2">
            <div>
              <CardTitle>{t("workspace.readinessTitle")}</CardTitle>
              <CardDescription className="mt-0.5">
                完成以下核心配置后，M2 检索导入与 M3 批量分析上线即可无缝开跑。
              </CardDescription>
            </div>
            <Badge variant="default">M1 工程底座</Badge>
          </div>
        </CardHeader>
        <CardContent className="divide-y divide-[var(--border-subtle)]">
          {readinessItems.map((item) => (
            <div
              key={item.label}
              className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
            >
              <div className="flex items-start gap-2.5">
                {item.ready ? (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--status-success)]" />
                ) : (
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--status-warning)]" />
                )}
                <div>
                  <div className="text-[13px] font-medium">{item.label}</div>
                  <div className="text-xs text-[var(--text-muted)]">
                    {item.detail}
                  </div>
                </div>
              </div>
              <Button variant="ghost" size="sm" onClick={item.action}>
                {item.ready ? "调整" : "立即配置"}
                <ArrowRight className="h-3.5 w-3.5" />
              </Button>
            </div>
          ))}
        </CardContent>
      </Card>

      {/* Empty State / Roadmap Notice */}
      <Card className="border-dashed">
        <CardContent className="flex flex-col items-start justify-between gap-4 py-6 sm:flex-row sm:items-center">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <Cpu className="h-4 w-4 text-[var(--accent-primary)]" />
              {t("workspace.emptyTitle")}
            </div>
            <p className="max-w-2xl text-xs leading-relaxed text-[var(--text-muted)]">
              {t("workspace.emptyDesc")}
            </p>
          </div>
          <div className="flex shrink-0 gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setActiveSection("templates")}
            >
              {t("workspace.viewTemplates")}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => openSettingsTab("security")}
            >
              <KeyRound className="h-3.5 w-3.5" />
              安全与诊断
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function MetricCard({
  icon,
  label,
  value,
  hint,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  hint: string;
}) {
  return (
    <Card>
      <CardContent className="py-4">
        <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
          <span>{label}</span>
          {icon}
        </div>
        <div className="mt-2 text-lg font-semibold tracking-tight">{value}</div>
        <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">{hint}</div>
      </CardContent>
    </Card>
  );
}
