import * as React from "react";
import {
  CheckCircle2,
  ExternalLink,
  Eye,
  EyeOff,
  FlaskConical,
  Loader2,
  XCircle,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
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
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/tauri";
import { extractErrorMessage } from "@/lib/utils";
import { useAppStore } from "@/stores/useAppStore";
import type { EasyScholarTestResult } from "@/types/ipc";

export function DataSourcesTab() {
  const { settings, updateSettings } = useAppStore();
  const { pushToast } = useToast();

  const [pubmedEmail, setPubmedEmail] = React.useState(settings.pubmedEmail);
  const [pubmedTool, setPubmedTool] = React.useState(settings.pubmedTool);
  const [ncbiKeyInput, setNcbiKeyInput] = React.useState("");
  const [showNcbiKey, setShowNcbiKey] = React.useState(false);

  const [esKeyInput, setEsKeyInput] = React.useState("");
  const [showEsKey, setShowEsKey] = React.useState(false);

  const [saving, setSaving] = React.useState(false);
  const [testingEs, setTestingEs] = React.useState(false);
  const [esTestResult, setEsTestResult] =
    React.useState<EasyScholarTestResult | null>(null);
  const [esTestError, setEsTestError] = React.useState<string | null>(null);

  React.useEffect(() => {
    setPubmedEmail(settings.pubmedEmail);
    setPubmedTool(settings.pubmedTool);
  }, [settings]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await updateSettings({
        pubmedEmail,
        pubmedTool,
        ncbiApiKey: ncbiKeyInput.trim().length > 0 ? ncbiKeyInput.trim() : undefined,
        easyscholarKey: esKeyInput.trim().length > 0 ? esKeyInput.trim() : undefined,
      });
      setNcbiKeyInput("");
      setEsKeyInput("");
      pushToast({
        title: "数据源与密钥配置已保存",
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

  const handleClearSecret = async (target: "ncbi" | "easyscholar") => {
    setSaving(true);
    try {
      if (target === "ncbi") {
        await updateSettings({ ncbiApiKey: "" });
      } else {
        await updateSettings({ easyscholarKey: "" });
      }
      pushToast({
        title: target === "ncbi" ? "已清空 NCBI API Key" : "已清空 EasyScholar Secret Key",
        variant: "default",
      });
    } catch (err) {
      pushToast({
        title: "清空失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    } finally {
      setSaving(false);
    }
  };

  const handleTestEasyScholar = async () => {
    setTestingEs(true);
    setEsTestError(null);
    setEsTestResult(null);
    try {
      const result = await api.testEasyScholarKey(
        esKeyInput.trim().length > 0 ? esKeyInput.trim() : undefined,
      );
      setEsTestResult(result);
      pushToast({
        title: result.message,
        description: result.rankSummary ?? undefined,
        variant: "success",
      });
    } catch (err) {
      const msg = extractErrorMessage(err);
      setEsTestError(msg);
      pushToast({
        title: "EasyScholar 校验失败",
        description: msg,
        variant: "error",
      });
    } finally {
      setTestingEs(false);
    }
  };

  return (
    <form onSubmit={(e) => void handleSave(e)} className="space-y-4">
      {/* PubMed / NCBI Card */}
      <Card>
        <CardHeader className="flex-row items-start justify-between space-y-0">
          <div>
            <div className="flex items-center gap-2">
              <CardTitle>PubMed (NCBI E-utilities)</CardTitle>
              {settings.hasNcbiApiKey ? (
                <Badge variant="success">10 req/s（已配 Key）</Badge>
              ) : (
                <Badge variant="secondary">3 req/s（标准匿名限速）</Badge>
              )}
            </div>
            <CardDescription className="mt-1">
              NCBI 建议携带联系邮箱与工具名；填写免费 NCBI API Key 可将检索下载速率提升至 10 次/秒。
            </CardDescription>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() =>
              void api.openExternalUrl("https://account.ncbi.nlm.nih.gov/settings/")
            }
          >
            NCBI 设置
            <ExternalLink className="h-3 w-3" />
          </Button>
        </CardHeader>

        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="pubmed-email">联系邮箱（推荐）</Label>
              <Input
                id="pubmed-email"
                type="email"
                value={pubmedEmail}
                onChange={(e) => setPubmedEmail(e.target.value)}
                placeholder="researcher@university.edu"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="pubmed-tool">工具标识名（tool）</Label>
              <Input
                id="pubmed-tool"
                value={pubmedTool}
                onChange={(e) => setPubmedTool(e.target.value)}
                placeholder="ScholarMind"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label htmlFor="ncbi-api-key">NCBI API Key（可选）</Label>
              {settings.hasNcbiApiKey && (
                <button
                  type="button"
                  onClick={() => void handleClearSecret("ncbi")}
                  className="text-[11px] text-[var(--status-danger)] hover:underline cursor-pointer"
                >
                  清空已存 Key
                </button>
              )}
            </div>
            <div className="relative">
              <Input
                id="ncbi-api-key"
                type={showNcbiKey ? "text" : "password"}
                className="font-mono-code pr-9"
                value={ncbiKeyInput}
                onChange={(e) => setNcbiKeyInput(e.target.value)}
                placeholder={
                  settings.hasNcbiApiKey
                    ? "••••••••••••••••（已安全存储，输入新值可替换）"
                    : "留空也可正常使用，填写后提升下载速度"
                }
                autoComplete="off"
              />
              <button
                type="button"
                onClick={() => setShowNcbiKey((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                aria-label="切换显示 NCBI Key"
              >
                {showNcbiKey ? (
                  <EyeOff className="h-3.5 w-3.5" />
                ) : (
                  <Eye className="h-3.5 w-3.5" />
                )}
              </button>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* EasyScholar Card */}
      <Card>
        <CardHeader className="flex-row items-start justify-between space-y-0">
          <div>
            <div className="flex items-center gap-2">
              <CardTitle>EasyScholar 期刊指标（可选）</CardTitle>
              {settings.hasEasyscholarKey ? (
                <Badge variant="success">已配置 Key</Badge>
              ) : (
                <Badge variant="secondary">未配置</Badge>
              )}
            </div>
            <CardDescription className="mt-1">
              用于自动获取影响因子、JCR/中科院分区、CCF 及 19 所高校期刊认定共 41 项指标，结果本地缓存 1 年。
            </CardDescription>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() =>
              void api.openExternalUrl("https://www.easyscholar.cc/console/user/open")
            }
          >
            EasyScholar 官网
            <ExternalLink className="h-3 w-3" />
          </Button>
        </CardHeader>

        <CardContent className="space-y-3">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label htmlFor="easyscholar-key">EasyScholar Secret Key</Label>
              {settings.hasEasyscholarKey && (
                <button
                  type="button"
                  onClick={() => void handleClearSecret("easyscholar")}
                  className="text-[11px] text-[var(--status-danger)] hover:underline cursor-pointer"
                >
                  清空已存 Key
                </button>
              )}
            </div>
            <div className="flex gap-2">
              <div className="relative flex-1">
                <Input
                  id="easyscholar-key"
                  type={showEsKey ? "text" : "password"}
                  className="font-mono-code pr-9"
                  value={esKeyInput}
                  onChange={(e) => setEsKeyInput(e.target.value)}
                  placeholder={
                    settings.hasEasyscholarKey
                      ? "••••••••••••••••（已安全存储，可直接测试或输入新值覆盖）"
                      : "粘贴 EasyScholar 开放接口 Secret Key"
                  }
                  autoComplete="off"
                />
                <button
                  type="button"
                  onClick={() => setShowEsKey((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                  aria-label="切换显示 EasyScholar Key"
                >
                  {showEsKey ? (
                    <EyeOff className="h-3.5 w-3.5" />
                  ) : (
                    <Eye className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>
              <Button
                type="button"
                variant="outline"
                disabled={testingEs}
                onClick={() => void handleTestEasyScholar()}
              >
                {testingEs ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <FlaskConical className="h-3.5 w-3.5" />
                )}
                测试连通性
              </Button>
            </div>
          </div>

          {esTestResult && (
            <div className="flex items-start gap-2 rounded-md border border-[var(--status-success)]/30 bg-[var(--status-success-bg)] px-3 py-2 text-xs text-[var(--status-success)]">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
              <div>
                <div className="font-medium">{esTestResult.message}</div>
                {esTestResult.rankSummary && (
                  <div className="mt-0.5 opacity-90">
                    样本期刊（{esTestResult.sampleJournal}）：{esTestResult.rankSummary}
                  </div>
                )}
              </div>
            </div>
          )}

          {esTestError && (
            <div className="flex items-start gap-2 rounded-md border border-[var(--status-danger)]/30 bg-[var(--status-danger-bg)] px-3 py-2 text-xs text-[var(--status-danger)]">
              <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{esTestError}</span>
            </div>
          )}
        </CardContent>
      </Card>

      <div className="flex justify-end">
        <Button type="submit" disabled={saving}>
          {saving ? "保存中…" : "保存数据源配置"}
        </Button>
      </div>
    </form>
  );
}
