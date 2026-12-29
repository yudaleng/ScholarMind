import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";

import type {
  AppSettings,
  BootstrapState,
  DiagnosticsReport,
  EasyScholarTestResult,
  FetchModelsResult,
  PingResult,
  ProviderDto,
  SaveProviderInput,
  SecretBackendPreference,
  SecretBackendStatus,
  TemplateDto,
  UpdateAppSettingsInput,
  VaultProtectionMode,
} from "@/types/ipc";

export function isTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    ("__TAURI_INTERNALS__" in window || "__TAURI__" in window)
  );
}

export const api = {
  getBootstrapState: () => invoke<BootstrapState>("get_bootstrap_state"),

  listProviders: () => invoke<ProviderDto[]>("list_providers"),

  saveProvider: (input: SaveProviderInput) =>
    invoke<ProviderDto>("save_provider", { input }),

  deleteProvider: (providerId: string) =>
    invoke<void>("delete_provider", { providerId }),

  fetchProviderModels: (providerId: string) =>
    invoke<FetchModelsResult>("fetch_provider_models", { providerId }),

  pingProviderModel: (providerId: string, modelId: string) =>
    invoke<PingResult>("ping_provider_model", { providerId, modelId }),

  getAppSettings: () => invoke<AppSettings>("get_app_settings"),

  updateAppSettings: (input: UpdateAppSettingsInput) =>
    invoke<AppSettings>("update_app_settings", { input }),

  testEasyScholarKey: (apiKey?: string) =>
    invoke<EasyScholarTestResult>("test_easyscholar_key", {
      apiKey: apiKey && apiKey.trim().length > 0 ? apiKey.trim() : null,
    }),

  listTemplates: () => invoke<TemplateDto[]>("list_templates"),

  getSecretBackendStatus: () =>
    invoke<SecretBackendStatus>("get_secret_backend_status"),

  setSecretBackendPreference: (preference: SecretBackendPreference) =>
    invoke<SecretBackendStatus>("set_secret_backend_preference", { preference }),

  setVaultProtectionMode: (mode: VaultProtectionMode, passphrase?: string) =>
    invoke<SecretBackendStatus>("set_vault_protection_mode", {
      mode,
      passphrase: passphrase ?? null,
    }),

  unlockSecretVault: (passphrase: string) =>
    invoke<SecretBackendStatus>("unlock_secret_vault", { passphrase }),

  resetSecretVault: () => invoke<SecretBackendStatus>("reset_secret_vault"),

  openLogDir: () => invoke<string>("open_log_dir"),

  exportDiagnostics: (savePath?: string) =>
    invoke<DiagnosticsReport>("export_diagnostics", {
      savePath: savePath ?? null,
    }),

  chooseDiagnosticsSavePath: async (): Promise<string | null> => {
    if (!isTauriRuntime()) return null;
    const date = new Date().toISOString().slice(0, 10);
    const chosen = await save({
      title: "导出 ScholarMind 诊断报告",
      defaultPath: `scholarmind-diagnostics-${date}.json`,
      filters: [{ name: "JSON", extensions: ["json"] }],
    });
    return typeof chosen === "string" ? chosen : null;
  },

  openExternalUrl: async (url: string): Promise<void> => {
    if (!url) return;
    if (isTauriRuntime()) {
      await openUrl(url);
    } else {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  },
};
