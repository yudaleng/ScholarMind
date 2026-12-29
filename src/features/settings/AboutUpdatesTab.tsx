import * as React from "react";
import {
  AlertCircle,
  ArrowUpCircle,
  CheckCircle2,
  ExternalLink,
  FolderOpen,
  Info,
  Loader2,
  RefreshCw,
  Save,
} from "lucide-react";

import { BrandMark } from "@/components/BrandMark";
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
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/tauri";
import {
  formatPlatformLabel,
  formatUpdateTimestamp,
  hasUpdateAvailable,
  isValidUpdateFeedUrl,
} from "@/lib/updater";
import { extractErrorMessage } from "@/lib/utils";
import { useAppStore } from "@/stores/useAppStore";

export function AboutUpdatesTab() {
  const {
    appVersion,
    settings,
    runtimeInfo,
    updateResult,
    checkingUpdate,
    loadRuntimeInfo,
    updateSettings,
    checkForUpdates,
    setUpdateDialogOpen,
  } = useAppStore();
  const { pushToast } = useToast();

  const [feedUrlDraft, setFeedUrlDraft] = React.useState(
    settings.updateFeedUrl,
  );
  const [savingFeed, setSavingFeed] = React.useState(false);

  React.useEffect(() => {
    setFeedUrlDraft(settings.updateFeedUrl);
  }, [settings.updateFeedUrl]);

  React.useEffect(() => {
    void loadRuntimeInfo().catch(() => {});
  }, [loadRuntimeInfo]);

  const officialDefaultFeed =
    runtimeInfo?.defaultUpdateFeedUrl ||
    "https://github.com/yudaleng/ScholarMind/releases/latest/download/latest.json";
  const officialReleasesUrl =
    runtimeInfo?.officialReleasesPageUrl ||
    "https://github.com/yudaleng/ScholarMind/releases";

  const feedDirty = feedUrlDraft.trim() !== settings.updateFeedUrl.trim();
  const feedValid = isValidUpdateFeedUrl(feedUrlDraft);

  const handleSaveFeedUrl = async () => {
    if (!feedValid) return;
    setSavingFeed(true);
    try {
      await updateSettings({ updateFeedUrl: feedUrlDraft.trim() });
      await loadRuntimeInfo().catch(() => {});
      pushToast({
        title: feedUrlDraft.trim()
          ? "已保存自定义更新源地址"
          : "已恢复官方默认更新源（yudaleng/ScholarMind）",
        variant: "success",
      });
    } catch (err) {
      pushToast({
        title: "保存更新源失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    } finally {
      setSavingFeed(false);
    }
  };

  const handleRestoreOfficialFeed = async () => {
    setFeedUrlDraft("");
    setSavingFeed(true);
    try {
      await updateSettings({ updateFeedUrl: "" });
      await loadRuntimeInfo().catch(() => {});
      pushToast({
        title: "已恢复官方默认更新源（yudaleng/ScholarMind）",
        variant: "success",
      });
    } catch (err) {
      pushToast({
        title: "恢复默认更新源失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    } finally {
      setSavingFeed(false);
    }
  };

  const handleToggleAutoCheck = async (checked: boolean) => {
    try {
      await updateSettings({ autoCheckUpdates: checked });
      pushToast({
        title: checked ? "已开启启动自动检查更新" : "已关闭启动自动检查更新",
        variant: "default",
      });
    } catch (err) {
      pushToast({
        title: "更新偏好保存失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    }
  };

  const handleCheckNow = async () => {
    try {
      if (feedDirty && feedValid) {
        await updateSettings({ updateFeedUrl: feedUrlDraft.trim() });
      }
      const res = await checkForUpdates(true);
      await loadRuntimeInfo().catch(() => {});
      if (res.status === "update_available") {
        pushToast({
          title: `发现新版本 v${res.latestVersion ?? ""}`,
          description: "可点击查看更新日志并前往下载",
          variant: "success",
        });
      } else if (res.status === "up_to_date") {
        pushToast({
          title: res.message,
          variant: "success",
        });
      } else if (res.status === "no_release") {
        pushToast({
          title: "当前仓库尚未发布正式版本",
          description: res.message,
          variant: "default",
        });
      } else if (res.status === "unconfigured") {
        pushToast({
          title: "尚未配置更新源",
          description: res.message,
          variant: "default",
        });
      } else {
        pushToast({
          title: "检查更新未成功",
          description: res.message,
          variant: "error",
        });
      }
    } catch (err) {
      pushToast({
        title: "检查更新出错",
        description: extractErrorMessage(err),
        variant: "error",
      });
    }
  };

  const platformText = runtimeInfo
    ? formatPlatformLabel(runtimeInfo.os, runtimeInfo.arch)
    : "正在读取运行环境…";

  return (
    <div className="space-y-4">
      {/* Version & Runtime Info Card */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <BrandMark className="h-10 w-10 shrink-0" />
              <div>
                <div className="flex items-center gap-2">
                  <CardTitle className="text-base">
                    ScholarMind Desktop
                  </CardTitle>
                  <Badge variant="secondary" className="font-mono-code">
                    v{runtimeInfo?.appVersion ?? appVersion}
                  </Badge>
                </div>
                <CardDescription className="mt-0.5">
                  本地优先科研文献检索、多格式导入、AI 结构化提取与初筛工作台
                </CardDescription>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void api.openExternalUrl(officialReleasesUrl)}
              >
                GitHub Releases
                <ExternalLink className="h-3.5 w-3.5" />
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={checkingUpdate || !feedValid}
                onClick={() => void handleCheckNow()}
              >
                {checkingUpdate ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                立即检查更新
              </Button>
            </div>
          </div>
        </CardHeader>

        <CardContent className="space-y-3 text-xs">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <InfoTile label="当前运行平台" value={platformText} />
            <InfoTile
              label="上次检查更新时间"
              value={formatUpdateTimestamp(
                runtimeInfo?.lastUpdateCheckAt ?? settings.lastUpdateCheckAt,
              )}
            />
          </div>

          {runtimeInfo && (
            <div className="space-y-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-[var(--text-muted)]">
                  数据目录 (SQLite / Vault)
                </span>
                <span className="max-w-md truncate font-mono-code text-[11px] text-[var(--text-secondary)]">
                  {runtimeInfo.appDataDir}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-[var(--text-muted)]">
                  滚动日志目录
                </span>
                <div className="flex items-center gap-2">
                  <span className="max-w-sm truncate font-mono-code text-[11px] text-[var(--text-secondary)]">
                    {runtimeInfo.logDir}
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-6 px-2 text-[11px]"
                    onClick={() => void api.openLogDir()}
                  >
                    <FolderOpen className="h-3 w-3" />
                    打开
                  </Button>
                </div>
              </div>
            </div>
          )}

          {/* Update Check Result Banner */}
          {updateResult && (
            <div
              className={
                updateResult.status === "update_available"
                  ? "flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--accent-primary)]/40 bg-[var(--accent-soft)]/60 px-3.5 py-2.5"
                  : updateResult.status === "up_to_date"
                    ? "flex items-center gap-2 rounded-lg border border-[var(--status-success)]/35 bg-[var(--status-success-bg)] px-3.5 py-2.5 text-[var(--status-success)]"
                    : updateResult.status === "error"
                      ? "flex items-center gap-2 rounded-lg border border-[var(--status-danger)]/35 bg-[var(--status-danger-bg)] px-3.5 py-2.5 text-[var(--status-danger)]"
                      : "flex items-center gap-2 rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)]/40 px-3.5 py-2.5 text-[var(--text-secondary)]"
              }
            >
              <div className="flex items-start gap-2">
                {updateResult.status === "update_available" ? (
                  <ArrowUpCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-primary)]" />
                ) : updateResult.status === "up_to_date" ? (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                ) : updateResult.status === "error" ? (
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                ) : (
                  <Info className="mt-0.5 h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                )}
                <div className="space-y-0.5">
                  <div className="font-medium">{updateResult.message}</div>
                  {updateResult.matchedAssetName && (
                    <div className="font-mono-code text-[10px] opacity-80">
                      推荐安装包：{updateResult.matchedAssetName}
                    </div>
                  )}
                </div>
              </div>

              {hasUpdateAvailable(updateResult) && (
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => setUpdateDialogOpen(true)}
                  >
                    查看更新日志
                  </Button>
                  {(updateResult.downloadUrl ??
                    updateResult.releasePageUrl) && (
                    <Button
                      type="button"
                      size="sm"
                      onClick={() =>
                        void api.openExternalUrl(
                          (updateResult.downloadUrl ??
                            updateResult.releasePageUrl)!,
                        )
                      }
                    >
                      下载新版
                      <ExternalLink className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Update Feed Configuration Card */}
      <Card>
        <CardHeader>
          <CardTitle>版本检查偏好与更新源</CardTitle>
          <CardDescription>
            默认检查官方仓库{" "}
            <span className="font-mono-code">yudaleng/ScholarMind</span> 的
            macOS / Windows 正式发布包（自动跳过草稿与预发布版本，主源不可达时自动回退 GitHub Releases API）。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div className="space-y-0.5">
              <div className="text-xs font-medium text-[var(--text-primary)]">
                启动时自动检查更新（每 24 小时最多 1 次）
              </div>
              <div className="text-[11px] text-[var(--text-muted)]">
                后台静默检查新版本，不打断当前科研阅读与批量分析。
              </div>
            </div>
            <Switch
              checked={settings.autoCheckUpdates}
              onCheckedChange={(v) => void handleToggleAutoCheck(v)}
              aria-label="启动时自动检查更新"
            />
          </div>

          <Separator />

          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label htmlFor="update-feed-url">
                更新源 URL（留空即使用官方默认源）
              </Label>
              {settings.updateFeedUrl.trim().length > 0 && (
                <button
                  type="button"
                  onClick={() => void handleRestoreOfficialFeed()}
                  className="text-[11px] text-[var(--accent-primary)] hover:underline cursor-pointer"
                >
                  恢复官方默认源
                </button>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              <Input
                id="update-feed-url"
                value={feedUrlDraft}
                onChange={(e) => setFeedUrlDraft(e.target.value)}
                placeholder={officialDefaultFeed}
                className="min-w-[260px] flex-1 font-mono-code text-xs"
              />
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={savingFeed || !feedDirty || !feedValid}
                onClick={() => void handleSaveFeedUrl()}
              >
                {savingFeed ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}
                保存地址
              </Button>
            </div>
            {!feedValid ? (
              <p className="text-[11px] text-[var(--status-danger)]">
                更新源地址必须以 https:// 开头（本机测试允许 http://127.0.0.1 或 http://localhost）。
              </p>
            ) : (
              <p className="text-[11px] text-[var(--text-muted)]">
                当前生效源：
                <span className="font-mono-code">
                  {settings.updateFeedUrl.trim() || officialDefaultFeed}
                </span>
              </p>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function InfoTile({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 px-3 py-2">
      <div className="text-[10px] text-[var(--text-muted)]">{label}</div>
      <div className="mt-0.5 font-medium text-[var(--text-primary)]">
        {value}
      </div>
    </div>
  );
}
