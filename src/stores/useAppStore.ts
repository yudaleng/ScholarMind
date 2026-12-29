import { create } from "zustand";

import i18n from "@/i18n";
import { api } from "@/lib/tauri";
import { applyThemePreference } from "@/lib/theme";
import { extractErrorMessage } from "@/lib/utils";
import type {
  AppSettings,
  DatabaseCounts,
  MetricDefinition,
  ProviderDto,
  ProviderPresetInfo,
  SaveProviderInput,
  SecretBackendPreference,
  SecretBackendStatus,
  TemplateDto,
  UpdateAppSettingsInput,
  VaultProtectionMode,
} from "@/types/ipc";

export type NavSection = "workspace" | "search" | "templates" | "settings";
export type SettingsTab =
  | "providers"
  | "slots"
  | "datasources"
  | "batch"
  | "backup"
  | "security"
  | "appearance";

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

  activeSection: NavSection;
  activeSettingsTab: SettingsTab;
  sidebarCollapsed: boolean;
  onboardingOpen: boolean;

  setActiveSection: (section: NavSection) => void;
  openSettingsTab: (tab: SettingsTab) => void;
  toggleSidebar: () => void;
  setOnboardingOpen: (open: boolean) => void;

  bootstrap: () => Promise<void>;
  refreshProviders: () => Promise<void>;
  refreshTemplates: () => Promise<TemplateDto[]>;
  loadMetricCatalog: () => Promise<MetricDefinition[]>;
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
  theme: "system",
  language: "zh-CN",
  onboardingCompleted: false,
};

export const useAppStore = create<AppStoreState>((set) => ({
  loading: true,
  initialized: false,
  initError: null,
  appVersion: "0.1.0",
  settings: DEFAULT_SETTINGS,
  secretBackend: null,
  presets: [],
  providers: [],
  templates: [],
  metricCatalog: [],
  counts: { papers: 0, projects: 0, templates: 0, providers: 0 },

  activeSection: "workspace",
  activeSettingsTab: "providers",
  sidebarCollapsed: false,
  onboardingOpen: false,

  setActiveSection: (section) => set({ activeSection: section }),
  openSettingsTab: (tab) =>
    set({ activeSection: "settings", activeSettingsTab: tab }),
  toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
  setOnboardingOpen: (open) => set({ onboardingOpen: open }),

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
        onboardingOpen: !state.settings.onboardingCompleted,
      });
    } catch (err) {
      set({
        loading: false,
        initError: extractErrorMessage(err),
      });
    }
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
