import {
  ArrowRight,
  Database,
  FileSpreadsheet,
  FileText,
  Globe,
  Sparkles,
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

const PLANNED_SOURCES = [
  {
    name: "PubMed 在线检索",
    ext: "esearch + efetch XML",
    desc: "自然语言生成检索式 + 精确命中数预览 + 默认 20 篇分片事务拉取与取消。",
    icon: Globe,
  },
  {
    name: "Web of Science",
    ext: ".xls / .xlsx",
    desc: "完整 26 列题录映射与 19 项扩展字段解析，自动容错表头空白与大小写。",
    icon: FileSpreadsheet,
  },
  {
    name: "PubMed 本地导出",
    ext: ".txt / .nbib",
    desc: "自动识别 MEDLINE / NBIB 与网页可读格式，优先提取 JT 期刊全称。",
    icon: FileText,
  },
  {
    name: "ScienceDirect",
    ext: ".txt",
    desc: "修复 Windows CRLF 分段与缺失 Keywords/Volume 字段静默丢弃问题。",
    icon: FileText,
  },
  {
    name: "RIS 标准引文",
    ext: ".ris",
    desc: "兼容 EndNote / Zotero / NoteExpress 导出的标准 RIS 标签文件。",
    icon: Database,
  },
  {
    name: "BibTeX 引文库",
    ext: ".bib",
    desc: "支持常见期刊/会议条目解析与基础 LaTeX 花括号、转义符号清理。",
    icon: Database,
  },
];

export function SearchImportPage() {
  const { t } = useTranslation();
  const { settings, providers, openSettingsTab } = useAppStore();

  const queryProvider = providers.find(
    (p) => p.id === settings.queryGenerationSlot?.providerId,
  );

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight">
            {t("searchImport.title")}
          </h1>
          <p className="mt-0.5 text-xs text-[var(--text-muted)]">
            {t("searchImport.subtitle")}
          </p>
        </div>
        <Badge variant="default">M2 即将接通</Badge>
      </div>

      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-[var(--accent-primary)]" />
            <CardTitle>{t("searchImport.comingM2Title")}</CardTitle>
          </div>
          <CardDescription>{t("searchImport.comingM2Desc")}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center justify-between gap-3 rounded-b-lg border-t border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 py-3.5 text-xs">
          <div className="flex flex-wrap items-center gap-4">
            <div>
              <span className="text-[var(--text-muted)]">检索式模型：</span>
              <span className="font-mono-code font-medium">
                {settings.queryGenerationSlot
                  ? `${queryProvider?.name ?? ""} / ${settings.queryGenerationSlot.modelId}`
                  : "未配置"}
              </span>
            </div>
            <div>
              <span className="text-[var(--text-muted)]">PubMed 邮箱：</span>
              <span className="font-medium">
                {settings.pubmedEmail || "未填写"}
              </span>
            </div>
            <div>
              <span className="text-[var(--text-muted)]">默认下载上限：</span>
              <span className="font-medium">
                {settings.defaultDownloadLimit} 篇
              </span>
            </div>
          </div>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => openSettingsTab("datasources")}
          >
            前往设置数据源
            <ArrowRight className="h-3.5 w-3.5" />
          </Button>
        </CardContent>
      </Card>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {PLANNED_SOURCES.map((source) => {
          const Icon = source.icon;
          return (
            <Card key={source.name}>
              <CardHeader className="pb-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Icon className="h-4 w-4 text-[var(--accent-primary)]" />
                    <CardTitle>{source.name}</CardTitle>
                  </div>
                  <Badge variant="outline" className="font-mono-code">
                    {source.ext}
                  </Badge>
                </div>
              </CardHeader>
              <CardContent>
                <p className="text-xs leading-relaxed text-[var(--text-muted)]">
                  {source.desc}
                </p>
              </CardContent>
            </Card>
          );
        })}
      </div>
    </div>
  );
}
