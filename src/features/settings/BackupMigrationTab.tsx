import * as React from "react";
import {
  Archive,
  CheckCircle2,
  Download,
  FileArchive,
  FolderOpen,
  Loader2,
  ShieldCheck,
  Upload,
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
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/tauri";
import { extractErrorMessage } from "@/lib/utils";
import { useAppStore } from "@/stores/useAppStore";
import { useProjectStore } from "@/stores/useProjectStore";
import type {
  BackupArchivePreview,
  BackupExportResult,
  BackupImportResult,
} from "@/types/ipc";

export function BackupMigrationTab() {
  const { pushToast } = useToast();
  const { reloadAfterImport, loadDashboardSummary } = useAppStore();
  const { loadProjects } = useProjectStore();

  const [exportingFull, setExportingFull] = React.useState(false);
  const [lastExport, setLastExport] = React.useState<BackupExportResult | null>(
    null,
  );

  const [inspecting, setInspecting] = React.useState(false);
  const [preview, setPreview] = React.useState<BackupArchivePreview | null>(
    null,
  );
  const [importing, setImporting] = React.useState(false);
  const [lastImport, setLastImport] = React.useState<BackupImportResult | null>(
    null,
  );

  const handleExportFullBackup = async () => {
    const date = new Date().toISOString().slice(0, 10);
    const savePath = await api.chooseBackupSavePath(
      `scholarmind-library-${date}`,
    );
    if (!savePath) return;

    setExportingFull(true);
    try {
      const res = await api.exportFullBackup(savePath);
      setLastExport(res);
      pushToast({
        title: "整库无密钥备份导出成功",
        description: `已打包 ${res.counts.projects} 个项目、${res.counts.papers} 篇文献与 ${res.counts.analysisResults} 条分析结果`,
        variant: "success",
      });
    } catch (err) {
      pushToast({
        title: "导出整库备份失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    } finally {
      setExportingFull(false);
    }
  };

  const handlePickAndInspectArchive = async () => {
    const archivePath = await api.chooseBackupArchiveFile();
    if (!archivePath) return;

    setInspecting(true);
    setLastImport(null);
    try {
      const info = await api.inspectBackupArchive(archivePath);
      setPreview(info);
      pushToast({
        title: "备份包完整性校验通过 (SHA-256)",
        description:
          info.bundleType === "single_project"
            ? `单项目分享包：${info.projectName ?? "未命名项目"}`
            : "整库迁移备份包",
        variant: "success",
      });
    } catch (err) {
      setPreview(null);
      pushToast({
        title: "备份包校验失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    } finally {
      setInspecting(false);
    }
  };

  const handleConfirmImport = async () => {
    if (!preview) return;
    setImporting(true);
    try {
      const result = await api.importBackupArchive(preview.archivePath);
      setLastImport(result);
      // M12: Clear preview immediately after successful import to prevent accidental double-import
      setPreview(null);
      await Promise.all([
        reloadAfterImport(),
        loadProjects(),
        loadDashboardSummary().catch(() => {}),
      ]);
      pushToast({
        title: "备份合并导入完成",
        description: `新增 ${result.importedPapers} 篇（合并 ${result.mergedPapers} 篇）、项目 ${result.importedProjects} 个、分析结果 ${result.importedAnalysisResults} 条`,
        variant: "success",
      });
    } catch (err) {
      pushToast({
        title: "导入备份失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Zero-Secret Guarantee Callout */}
      <div className="flex items-start gap-2.5 rounded-lg border border-[var(--status-success)]/35 bg-[var(--status-success-bg)] px-4 py-3 text-xs text-[var(--status-success)]">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
        <div className="space-y-0.5">
          <div className="font-semibold">
            零密钥便携归档设计（安全可分享）
          </div>
          <p className="opacity-90">
            导出的 <code className="font-mono-code">.scholarmind.zip</code>{" "}
            整库备份包与单项目分享包<strong>绝不包含任何 API Key、NCBI Key、EasyScholar Key 或密钥保险箱数据</strong>。迁移到新电脑后，导入备份再重新填入密钥即可无缝恢复工作。
          </p>
        </div>
      </div>

      {/* Full Library Export Card */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-2">
                <Archive className="h-4 w-4 text-[var(--accent-primary)]" />
                导出整库无密钥备份 (.scholarmind.zip)
              </CardTitle>
              <CardDescription className="mt-1">
                完整打包全部项目、全局文献库、自定义模板、AI 提取与人工修订结果、初筛状态与备注、EasyScholar 41 项期刊指标缓存以及脱敏的供应商模型目录。
              </CardDescription>
            </div>
            <Button
              type="button"
              size="sm"
              disabled={exportingFull}
              onClick={() => void handleExportFullBackup()}
            >
              {exportingFull ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              一键导出整库备份
            </Button>
          </div>
        </CardHeader>
        {lastExport && (
          <CardContent>
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--border-default)] bg-[var(--bg-subtle)]/40 px-3 py-2.5 text-xs">
              <div className="space-y-0.5">
                <div className="font-medium text-[var(--text-primary)]">
                  最近导出：{lastExport.counts.projects} 个项目 ·{" "}
                  {lastExport.counts.papers} 篇文献 ·{" "}
                  {lastExport.counts.analysisResults} 条分析 ·{" "}
                  {lastExport.counts.journalMetricsCache} 条期刊缓存
                </div>
                <div className="break-all font-mono-code text-[10px] text-[var(--text-muted)]">
                  {lastExport.outputPath}
                </div>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void api.revealLocalFile(lastExport.outputPath)}
              >
                <FolderOpen className="h-3.5 w-3.5" />
                定位文件
              </Button>
            </div>
          </CardContent>
        )}
      </Card>

      {/* Inspect & Import Card */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-2">
                <FileArchive className="h-4 w-4 text-[var(--accent-primary)]" />
                导入备份或单项目分享包 (.scholarmind.zip)
              </CardTitle>
              <CardDescription className="mt-1">
                导入前自动校验 manifest 与全部文件的 SHA-256 完整性，并在单个数据库事务内按 UUID / PMID / DOI / 标题智能幂等合并，不覆盖本机更新的记录。
              </CardDescription>
            </div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={inspecting}
              onClick={() => void handlePickAndInspectArchive()}
            >
              {inspecting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Upload className="h-3.5 w-3.5" />
              )}
              选择备份包并预览校验
            </Button>
          </div>
        </CardHeader>

        {(preview || lastImport) && (
          <CardContent className="space-y-3">
            {preview && (
              <div className="space-y-3 rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)]/35 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="success">SHA-256 校验通过</Badge>
                    <Badge variant="outline">
                      {preview.bundleType === "single_project"
                        ? `单项目分享包${preview.projectName ? ` · ${preview.projectName}` : ""}`
                        : "整库备份包"}
                    </Badge>
                    <Badge variant="secondary">
                      格式 v{preview.formatVersion} · 应用 v{preview.appVersion}
                    </Badge>
                    {!preview.containsSecrets && (
                      <Badge variant="success">不含密钥</Badge>
                    )}
                  </div>
                  <span className="font-mono-code text-[11px] text-[var(--text-muted)]">
                    {preview.exportedAt}
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <CountPill label="文献篇数" value={preview.counts.papers} />
                  <CountPill label="项目数" value={preview.counts.projects} />
                  <CountPill
                    label="分析结果"
                    value={preview.counts.analysisResults}
                  />
                  <CountPill
                    label="期刊缓存"
                    value={preview.counts.journalMetricsCache}
                  />
                  <CountPill label="模板数" value={preview.counts.templates} />
                  <CountPill
                    label="项目关联"
                    value={preview.counts.projectPapers}
                  />
                  <CountPill
                    label="公开供应商"
                    value={preview.counts.providers}
                  />
                  <CountPill
                    label="非敏感设置"
                    value={preview.counts.appSettings}
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2.5">
                  <span className="max-w-md truncate font-mono-code text-[10px] text-[var(--text-muted)]">
                    {preview.archivePath}
                  </span>
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setPreview(null)}
                    >
                      取消
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      disabled={importing}
                      onClick={() => void handleConfirmImport()}
                    >
                      {importing ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <CheckCircle2 className="h-3.5 w-3.5" />
                      )}
                      确认合并导入
                    </Button>
                  </div>
                </div>
              </div>
            )}

            {lastImport && (
              <div className="flex items-start gap-2 rounded-lg border border-[var(--status-success)]/35 bg-[var(--status-success-bg)] px-3.5 py-2.5 text-xs text-[var(--status-success)]">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                <div>
                  <div className="font-semibold">导入合并已完成</div>
                  <div className="mt-0.5 opacity-90">
                    新增文献 {lastImport.importedPapers} 篇（智能合并{" "}
                    {lastImport.mergedPapers} 篇）、导入项目{" "}
                    {lastImport.importedProjects} 个、模板{" "}
                    {lastImport.importedTemplates} 套、分析结果{" "}
                    {lastImport.importedAnalysisResults} 条、期刊缓存{" "}
                    {lastImport.importedJournalMetrics} 条。
                  </div>
                </div>
              </div>
            )}
          </CardContent>
        )}
      </Card>
    </div>
  );
}

function CountPill({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5">
      <div className="text-[10px] text-[var(--text-muted)]">{label}</div>
      <div className="font-mono-code text-sm font-semibold text-[var(--text-primary)]">
        {value}
      </div>
    </div>
  );
}
