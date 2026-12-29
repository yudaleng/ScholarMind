import { ArrowUpCircle, ExternalLink } from "lucide-react";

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
import { api } from "@/lib/tauri";
import { hasUpdateAvailable } from "@/lib/updater";
import { useAppStore } from "@/stores/useAppStore";

export function UpdateDialog() {
  const { updateDialogOpen, setUpdateDialogOpen, updateResult } = useAppStore();

  if (!hasUpdateAvailable(updateResult)) {
    return null;
  }

  const targetUrl = updateResult.downloadUrl ?? updateResult.releasePageUrl;

  const handleOpenDownload = async () => {
    if (!targetUrl) return;
    await api.openExternalUrl(targetUrl);
  };

  return (
    <Dialog open={updateDialogOpen} onOpenChange={setUpdateDialogOpen}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <div className="flex items-center gap-2">
            <ArrowUpCircle className="h-4 w-4 text-[var(--accent-primary)]" />
            <DialogTitle>
              {updateResult.releaseName ??
                `发现新版本 ScholarMind v${updateResult.latestVersion}`}
            </DialogTitle>
          </div>
          <DialogDescription>
            当前版本 v{updateResult.currentVersion} → 最新版本 v
            {updateResult.latestVersion}
            {updateResult.publishedAt
              ? ` · 发布时间 ${updateResult.publishedAt.slice(0, 10)}`
              : ""}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          {updateResult.matchedAssetName && (
            <div className="flex items-center justify-between rounded-md border border-[var(--border-default)] bg-[var(--bg-subtle)]/50 px-3 py-2 text-xs">
              <span className="text-[var(--text-muted)]">
                已匹配本机架构安装包
              </span>
              <Badge variant="secondary" className="font-mono-code text-[11px]">
                {updateResult.matchedAssetName}
              </Badge>
            </div>
          )}

          <div className="space-y-1.5">
            <div className="text-xs font-medium text-[var(--text-secondary)]">
              版本更新说明
            </div>
            <div className="max-h-60 overflow-y-auto whitespace-pre-wrap rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/30 p-3 text-xs leading-relaxed text-[var(--text-primary)]">
              {updateResult.releaseNotes ?? "暂无详细更新说明，可前往发布页查看完整变更记录。"}
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => setUpdateDialogOpen(false)}
          >
            稍后再说
          </Button>
          {updateResult.releasePageUrl &&
            updateResult.releasePageUrl !== targetUrl && (
              <Button
                type="button"
                variant="secondary"
                onClick={() =>
                  void api.openExternalUrl(updateResult.releasePageUrl!)
                }
              >
                查看发布页
                <ExternalLink className="h-3.5 w-3.5" />
              </Button>
            )}
          {targetUrl && (
            <Button type="button" onClick={() => void handleOpenDownload()}>
              打开浏览器下载
              <ExternalLink className="h-3.5 w-3.5" />
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
