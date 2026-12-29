import { create } from "zustand";

import i18n from "@/i18n";
import { api } from "@/lib/tauri";
import { applyThemePreference } from "@/lib/theme";
import { extractErrorMessage } from "@/lib/utils";
import type {
  AppRuntimeInfo,
  AppSettings,
  DashboardSummaryDto,
  DatabaseCounts,
  MetricDefinition,
  ProviderDto,
  ProviderPresetInfo,
  SaveProviderInput,
  SecretBackendPreference,
  SecretBackendStatus,
  TemplateDto,
  UpdateAppSettingsInput,
  UpdateCheckResult,
  VaultProtectionMode,
} from "@/types/ipc";

export type NavSection = "dashboard" | "project" | "templates" | "settings";
export type SettingsTab =
  | "models"
  | "datasources"
  | "preferences"
  | "backup"
  | "security"
  | "appearance_updates";

interface AppStoreState {
  loading: boolean;
  initialized: boolean;
  initError: string | null;
  appVersion: string;
  settings: AppSettings;
  secretBackend: SecretBackendStatus | null;
  presets: ProviderPresetInfo[];
  providers: ProviderDto[];
  templates: TemplateDto[];
  metricCatalog: MetricDefinition[];
  counts: DatabaseCounts;
  runtimeInfo: AppRuntimeInfo | null;
  dashboardSummary: DashboardSummaryDto | null;
  dashboardLoading: boolean;
  updateResult: UpdateCheckResult | null;
  checkingUpdate: boolean;
  updateDialogOpen: boolean;

  activeSection: NavSection;
  activeSettingsTab: SettingsTab;
  sidebarCollapsed: boolean;
  onboardingOpen: boolean;

  setActiveSection: (section: NavSection) => void;
  openSettingsTab: (tab: SettingsTab) => void;
  toggleSidebar: () => void;
  setOnboardingOpen: (open: boolean) => void;
  setUpdateDialogOpen: (open: boolean) => void;

  bootstrap: () => Promise<void>;
  reloadAfterImport: () => Promise<void>;
  refreshProviders: () => Promise<void>;
  refreshTemplates: () => Promise<TemplateDto[]>;
  loadMetricCatalog: () => Promise<MetricDefinition[]>;
  loadRuntimeInfo: () => Promise<AppRuntimeInfo>;
  loadDashboardSummary: () => Promise<DashboardSummaryDto>;
  checkForUpdates: (force?: boolean) => Promise<UpdateCheckResult>;
  saveProvider: (input: SaveProviderInput) => Promise<ProviderDto>;
  deleteProvider: (providerId: string) => Promise<void>;
  updateSettings: (input: UpdateAppSettingsInput) => Promise<AppSettings>;
  setSecretBackendPreference: (
    pref: SecretBackendPreference,
  ) => Promise<SecretBackendStatus>;
  setVaultProtectionMode: (
    mode: VaultProtectionMode,
    passphrase?: string,
  ) => Promise<SecretBackendStatus>;
  unlockSecretVault: (passphrase: string) => Promise<SecretBackendStatus>;
  resetSecretVault: () => Promise<SecretBackendStatus>;
}

const DEFAULT_SETTINGS: AppSettings = {
  queryGenerationSlot: null,
  batchAnalysisSlot: null,
  pubmedEmail: "",
  pubmedTool: "ScholarMind",
  hasNcbiApiKey: false,
  hasEasyscholarKey: false,
  defaultConcurrency: 2,
  defaultTimeoutSecs: 90,
  defaultDownloadLimit: 20,
  disableThinkingForReasoningModels: true,
  includeTranslationInAnalysis: true,
  enableScreeningMode: false,
  theme: "system",
  language: "zh-CN",
  onboardingCompleted: false,
  autoCheckUpdates: true,
  updateFeedUrl: "",
  lastUpdateCheckAt: null,
};

export const useAppStore = create<AppStoreState>((set) => ({
  loading: true,
  initialized: false,
  initError: null,
  appVersion: "1.0.1",
  settings: DEFAULT_SETTINGS,
  secretBackend: null,
  presets: [],
  providers: [],
  templates: [],
  metricCatalog: [],
  counts: { papers: 0, projects: 0, templates: 0, providers: 0 },
  runtimeInfo: null,
  dashboardSummary: null,
  dashboardLoading: false,
  updateResult: null,
  checkingUpdate: false,
  updateDialogOpen: false,

  activeSection: "dashboard",
  activeSettingsTab: "models",
  sidebarCollapsed: false,
  onboardingOpen: false,

  setActiveSection: (section) => set({ activeSection: section }),
  openSettingsTab: (tab) =>
    set({ activeSection: "settings", activeSettingsTab: tab }),
  toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
  setOnboardingOpen: (open) => set({ onboardingOpen: open }),
  setUpdateDialogOpen: (open) => set({ updateDialogOpen: open }),

  bootstrap: async () => {
    set({ loading: true, initError: null });
    try {
      const state = await api.getBootstrapState();
      applyThemePreference(state.settings.theme);
      await i18n.changeLanguage(state.settings.language);
      set({
        loading: false,
        initialized: true,
        appVersion: state.appVersion,
        settings: state.settings,
        secretBackend: state.secretBackend,
        presets: state.presets,
        providers: state.providers,
        templates: state.templates,
        counts: state.counts,
        // M10: Only auto-open OnboardingWizard on clean start when no providers are configured yet
        onboardingOpen:
          !state.settings.onboardingCompleted && state.providers.length === 0,
      });
    } catch (err) {
      set({
        loading: false,
        initError: extractErrorMessage(err),
      });
    }
  },

  reloadAfterImport: async () => {
    const state = await api.getBootstrapState();
    applyThemePreference(state.settings.theme);
    await i18n.changeLanguage(state.settings.language);
    set({
      appVersion: state.appVersion,
      settings: state.settings,
      secretBackend: state.secretBackend,
      presets: state.presets,
      providers: state.providers,
      templates: state.templates,
      counts: state.counts,
    });
  },

  refreshProviders: async () => {
    const providers = await api.listProviders();
    set((s) => ({
      providers,
      counts: { ...s.counts, providers: providers.length },
    }));
  },

  refreshTemplates: async () => {
    const templates = await api.listTemplates(false);
    set((s) => ({
      templates,
      counts: { ...s.counts, templates: templates.length },
    }));
    return templates;
  },

  loadMetricCatalog: async () => {
    const catalog = await api.listEasyScholarMetricCatalog();
    set({ metricCatalog: catalog });
    return catalog;
  },

  loadRuntimeInfo: async () => {
    const info = await api.getAppRuntimeInfo();
    set({ runtimeInfo: info });
    return info;
  },

  loadDashboardSummary: async () => {
    set({ dashboardLoading: true });
    try {
      const summary = await api.getDashboardSummary();
      set({ dashboardSummary: summary, dashboardLoading: false });
      return summary;
    } catch (err) {
      set({ dashboardLoading: false });
      throw err;
    }
  },

  checkForUpdates: async (force = false) => {
    set({ checkingUpdate: true });
    try {
      const result = await api.checkAppUpdate(force);
      set((s) => ({
        checkingUpdate: false,
        updateResult: result,
        settings:
          result.checkedAt &&
          (result.status === "up_to_date" ||
            result.status === "update_available" ||
            result.status === "no_release")
            ? { ...s.settings, lastUpdateCheckAt: result.checkedAt }
            : s.settings,
        runtimeInfo:
          s.runtimeInfo &&
          result.checkedAt &&
          (result.status === "up_to_date" ||
            result.status === "update_available" ||
            result.status === "no_release")
            ? { ...s.runtimeInfo, lastUpdateCheckAt: result.checkedAt }
            : s.runtimeInfo,
      }));
      return result;
    } catch (err) {
      set({ checkingUpdate: false });
      throw err;
    }
  },

  saveProvider: async (input) => {
    const saved = await api.saveProvider(input);
    const providers = await api.listProviders();
    const secretBackend = await api.getSecretBackendStatus();
    set((s) => ({
      providers,
      secretBackend,
      counts: { ...s.counts, providers: providers.length },
    }));
    return saved;
  },

  deleteProvider: async (providerId) => {
    await api.deleteProvider(providerId);
    const [providers, settings] = await Promise.all([
      api.listProviders(),
      api.getAppSettings(),
    ]);
    set((s) => ({
      providers,
      settings,
      counts: { ...s.counts, providers: providers.length },
    }));
  },

  updateSettings: async (input) => {
    const updated = await api.updateAppSettings(input);
    if (input.theme) {
      applyThemePreference(updated.theme);
    }
    if (input.language) {
      await i18n.changeLanguage(updated.language);
    }
    const secretBackend = await api.getSecretBackendStatus();
    set({ settings: updated, secretBackend });
    return updated;
  },

  setSecretBackendPreference: async (pref) => {
    const status = await api.setSecretBackendPreference(pref);
    const [providers, settings] = await Promise.all([
      api.listProviders(),
      api.getAppSettings(),
    ]);
    set({ secretBackend: status, providers, settings });
    return status;
  },

  setVaultProtectionMode: async (mode, passphrase) => {
    const status = await api.setVaultProtectionMode(mode, passphrase);
    set({ secretBackend: status });
    return status;
  },

  unlockSecretVault: async (passphrase) => {
    const status = await api.unlockSecretVault(passphrase);
    const [providers, settings] = await Promise.all([
      api.listProviders(),
      api.getAppSettings(),
    ]);
    set({ secretBackend: status, providers, settings });
    return status;
  },

  resetSecretVault: async () => {
    const status = await api.resetSecretVault();
    const [providers, settings] = await Promise.all([
      api.listProviders(),
      api.getAppSettings(),
    ]);
    set({ secretBackend: status, providers, settings });
    return status;
  },
}));
