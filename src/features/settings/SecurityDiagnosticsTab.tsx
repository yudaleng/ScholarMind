import * as React from "react";
import {
  AlertTriangle,
  Download,
  FolderOpen,
  Lock,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Unlock,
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/tauri";
import { extractErrorMessage } from "@/lib/utils";
import { useAppStore } from "@/stores/useAppStore";
import type { DiagnosticsReport, SecretBackendPreference } from "@/types/ipc";

export function SecurityDiagnosticsTab() {
  const {
    secretBackend,
    setSecretBackendPreference,
    setVaultProtectionMode,
    unlockSecretVault,
    resetSecretVault,
    setOnboardingOpen,
  } = useAppStore();
  const { pushToast } = useToast();

  const [passphraseInput, setPassphraseInput] = React.useState("");
  const [unlockInput, setUnlockInput] = React.useState("");
  const [resetDialogOpen, setResetDialogOpen] = React.useState(false);
  const [diagnosticsPreview, setDiagnosticsPreview] =
    React.useState<DiagnosticsReport | null>(null);
  const [busy, setBusy] = React.useState(false);

  const activeLabel =
    secretBackend?.activeBackend === "os_keychain"
      ? "系统原生钥匙串"
      : "加密本地保险箱 (Argon2id + AES-256-GCM)";

  const handleBackendChange = async (pref: SecretBackendPreference) => {
    setBusy(true);
    try {
      const status = await setSecretBackendPreference(pref);
      pushToast({
        title:
          status.activeBackend === "os_keychain"
            ? "已切换至系统原生钥匙串"
            : "已切换至加密本地保险箱",
        description: status.fallbackReason ?? undefined,
        variant: "success",
      });
    } catch (err) {
      pushToast({
        title: "切换密钥后端失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSetPassphrase = async () => {
    setBusy(true);
    try {
      await setVaultProtectionMode("master_passphrase", passphraseInput);
      setPassphraseInput("");
      pushToast({
        title: "已为加密本地保险箱启用主口令保护",
        variant: "success",
      });
    } catch (err) {
      pushToast({
        title: "设置主口令失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSwitchMachineDerived = async () => {
    setBusy(true);
    try {
      await setVaultProtectionMode("machine_derived");
      pushToast({
        title: "已切换为本机自动密封模式",
        variant: "success",
      });
    } catch (err) {
      pushToast({
        title: "切换失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleUnlock = async () => {
    setBusy(true);
    try {
      await unlockSecretVault(unlockInput);
      setUnlockInput("");
      pushToast({
        title: "加密保险箱已解锁",
        variant: "success",
      });
    } catch (err) {
      pushToast({
        title: "解锁失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleResetVault = async () => {
    setBusy(true);
    try {
      await resetSecretVault();
      setResetDialogOpen(false);
      pushToast({
        title: "加密本地保险箱已重置",
        description: "如曾有密钥存储在保险箱中，请重新填写保存。",
        variant: "default",
      });
    } catch (err) {
      pushToast({
        title: "重置失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleOpenLogDir = async () => {
    try {
      const path = await api.openLogDir();
      pushToast({
        title: "已打开日志目录",
        description: path,
        variant: "default",
      });
    } catch (err) {
      pushToast({
        title: "打开日志目录失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    }
  };

  const handleExportDiagnostics = async () => {
    try {
      const savePath = await api.chooseDiagnosticsSavePath();
      const report = await api.exportDiagnostics(savePath ?? undefined);
      setDiagnosticsPreview(report);
      pushToast({
        title: savePath ? "诊断报告已导出到文件" : "已生成无密钥诊断摘要",
        description: savePath ?? "已确认不含任何 API Key 或明文密钥",
        variant: "success",
      });
    } catch (err) {
      pushToast({
        title: "导出诊断信息失败",
        description: extractErrorMessage(err),
        variant: "error",
      });
    }
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-[var(--status-success)]" />
              <CardTitle>密钥安全存储后端</CardTitle>
            </div>
            <Badge
              variant={
                secretBackend?.activeBackend === "os_keychain"
                  ? "success"
                  : "default"
              }
            >
              当前使用：{activeLabel}
            </Badge>
          </div>
          <CardDescription>
            所有 AI API Key、NCBI Key 与 EasyScholar Key 绝不写入 SQLite 数据库或日志文件。默认优先使用系统原生钥匙串；不可用时自动降级为 AES-256-GCM 加密本地保险箱。
          </CardDescription>
        </CardHeader>

        <CardContent className="space-y-4">
          {secretBackend?.fallbackReason && (
            <div className="flex items-start gap-2 rounded-md border border-[var(--status-warning)]/30 bg-[var(--status-warning-bg)] px-3 py-2 text-xs text-[var(--status-warning)]">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{secretBackend.fallbackReason}</span>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant={
                secretBackend?.preferredBackend !== "encrypted_vault"
                  ? "default"
                  : "outline"
              }
              size="sm"
              disabled={busy}
              onClick={() => void handleBackendChange("auto")}
            >
              优先系统钥匙串（自动探测）
            </Button>
            <Button
              type="button"
              variant={
                secretBackend?.preferredBackend === "encrypted_vault"
                  ? "default"
                  : "outline"
              }
              size="sm"
              disabled={busy}
              onClick={() => void handleBackendChange("encrypted_vault")}
            >
              使用加密本地保险箱
            </Button>
          </div>

          <Separator />

          {/* Encrypted Vault Protection Mode */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <div className="text-xs font-medium text-[var(--text-primary)]">
                  加密本地保险箱保护模式
                </div>
                <div className="text-[11px] text-[var(--text-muted)]">
                  当前模式：
                  {secretBackend?.vaultMode === "master_passphrase"
                    ? "自定义主口令加密"
                    : "本机自动派生密封密钥（免每次弹窗）"}
                </div>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-[var(--status-danger)] hover:text-[var(--status-danger)]"
                onClick={() => setResetDialogOpen(true)}
              >
                <RotateCcw className="h-3.5 w-3.5" />
                重置保险箱
              </Button>
            </div>

            {secretBackend?.vaultLocked &&
            secretBackend?.vaultMode === "master_passphrase" ? (
              <div className="flex items-center gap-2 rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)] p-3">
                <Lock className="h-4 w-4 text-[var(--status-warning)]" />
                <Input
                  type="password"
                  value={unlockInput}
                  onChange={(e) => setUnlockInput(e.target.value)}
                  placeholder="输入主口令解锁本地保险箱"
                  className="max-w-xs"
                />
                <Button
                  type="button"
                  size="sm"
                  disabled={busy || !unlockInput}
                  onClick={() => void handleUnlock()}
                >
                  <Unlock className="h-3.5 w-3.5" />
                  解锁
                </Button>
              </div>
            ) : secretBackend?.vaultLocked ? (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--status-danger)]/40 bg-[var(--bg-subtle)] p-3 text-xs text-[var(--status-danger)]">
                <span>
                  本机自动加密保险箱文件已损坏或设备指纹变更，无法自动解密；请点击右上角「重置保险箱」后重新保存密钥。
                </span>
              </div>
            ) : secretBackend?.vaultMode === "master_passphrase" ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => void handleSwitchMachineDerived()}
              >
                切回本机自动密封模式
              </Button>
            ) : (
              <div className="space-y-1.5">
                <Label htmlFor="vault-passphrase">
                  可选：为加密本地保险箱设置主口令（至少 6 位）
                </Label>
                <div className="flex max-w-md gap-2">
                  <Input
                    id="vault-passphrase"
                    type="password"
                    value={passphraseInput}
                    onChange={(e) => setPassphraseInput(e.target.value)}
                    placeholder="设置强口令以加强本地保险箱保护"
                  />
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={busy || passphraseInput.length < 6}
                    onClick={() => void handleSetPassphrase()}
                  >
                    启用主口令
                  </Button>
                </div>
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Logs & Diagnostics Card */}
      <Card>
        <CardHeader>
          <CardTitle>日志与系统诊断</CardTitle>
          <CardDescription>
            自动滚动记录桌面端运行日志；导出的诊断报告仅含版本号、数据库迁移版本、统计计数与配置摘要，绝不包含任何密钥。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="secondary"
              onClick={() => void handleOpenLogDir()}
            >
              <FolderOpen className="h-4 w-4" />
              打开日志目录
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={() => void handleExportDiagnostics()}
            >
              <Download className="h-4 w-4" />
              导出诊断包 (JSON)
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => setOnboardingOpen(true)}
            >
              <Sparkles className="h-4 w-4" />
              重新打开首次配置向导
            </Button>
          </div>

          {diagnosticsPreview && (
            <pre className="font-mono-code max-h-60 overflow-auto rounded-lg border border-[var(--border-default)] bg-[var(--bg-subtle)] p-3 text-[11px] leading-relaxed text-[var(--text-secondary)]">
              {JSON.stringify(diagnosticsPreview, null, 2)}
            </pre>
          )}
        </CardContent>
      </Card>

      <Dialog open={resetDialogOpen} onOpenChange={setResetDialogOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>确认重置加密本地保险箱？</DialogTitle>
            <DialogDescription>
              此操作将永久删除本地 <span className="font-mono-code">secrets.vault.enc</span> 文件并恢复为本机自动密封模式。不影响已保存在系统原生钥匙串中的密钥，也不影响 SQLite 文献库。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setResetDialogOpen(false)}>
              取消
            </Button>
            <Button
              variant="destructive"
              disabled={busy}
              onClick={() => void handleResetVault()}
            >
              确认重置
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
