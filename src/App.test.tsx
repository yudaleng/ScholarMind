import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import App from "@/App";
import "@/i18n";
import { api } from "@/lib/tauri";
import { useAppStore } from "@/stores/useAppStore";
import { useProjectStore } from "@/stores/useProjectStore";
import type { BootstrapState, DashboardSummaryDto } from "@/types/ipc";

const mockBootstrap: BootstrapState = {
  appVersion: "1.0.1",
  settings: {
    queryGenerationSlot: {
      providerId: "prov-1",
      modelId: "Qwen/Qwen2.5-7B-Instruct",
    },
    batchAnalysisSlot: {
      providerId: "prov-1",
      modelId: "deepseek-ai/DeepSeek-V3.2",
    },
    pubmedEmail: "scholar@example.edu",
    pubmedTool: "ScholarMind",
    hasNcbiApiKey: true,
    hasEasyscholarKey: false,
    defaultConcurrency: 2,
    defaultTimeoutSecs: 90,
    defaultDownloadLimit: 20,
    disableThinkingForReasoningModels: true,
    includeTranslationInAnalysis: true,
    enableScreeningMode: false,
    theme: "system",
    language: "zh-CN",
    onboardingCompleted: true,
    autoCheckUpdates: true,
    updateFeedUrl: "",
    lastUpdateCheckAt: null,
  },
  secretBackend: {
    activeBackend: "os_keychain",
    preferredBackend: "auto",
    osKeychainAvailable: true,
    fallbackReason: null,
    vaultMode: "machine_derived",
    vaultLocked: false,
    vaultFileExists: false,
  },
  presets: [
    {
      id: "siliconflow",
      name: "硅基流动 (SiliconFlow)",
      defaultBaseUrl: "https://api.siliconflow.cn/v1",
      requiresApiKey: true,
      supportsModelsApi: true,
      docsUrl: "https://cloud.siliconflow.cn/account/ak",
      description: "国内高速直连",
      defaultModelHint: "Qwen/Qwen2.5-7B-Instruct",
    },
  ],
  providers: [
    {
      id: "prov-1",
      preset: "siliconflow",
      name: "硅基流动",
      baseUrl: "https://api.siliconflow.cn/v1",
      supportsModelsApi: true,
      enabledModels: [
        "Qwen/Qwen2.5-7B-Instruct",
        "deepseek-ai/DeepSeek-V3.2",
      ],
      manualModels: [],
      modelPricing: {},
      isEnabled: true,
      sortOrder: 0,
      hasApiKey: true,
      requiresApiKey: true,
      createdAt: 1,
      updatedAt: 1,
    },
  ],
  templates: [
    {
      id: "tpl-1",
      slug: "general-abstract-reading",
      name: "通用科研摘要精读",
      version: 1,
      isBuiltin: true,
      description: "通用精读模板",
      outputLanguage: "zh-CN",
      fields: [
        {
          key: "background_problem",
          label: "研究背景与问题",
          description: "背景描述",
          dataType: "text",
          required: true,
        },
      ],
      customInstructions: null,
      createdAt: 1,
      updatedAt: 1,
    },
  ],
  counts: {
    papers: 0,
    projects: 0,
    templates: 1,
    providers: 1,
  },
};

const mockDashboard: DashboardSummaryDto = {
  totalUniquePapers: 42,
  totalCachedJournals: 12,
  totalCacheReusedAnalyses: 8,
  activeBatches: [],
  activeDownloads: [],
  recentProjects: [],
};

describe("ScholarMind App v1.0.1 workbench", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useAppStore.setState({
      loading: true,
      initialized: false,
      initError: null,
      activeSection: "dashboard",
      activeSettingsTab: "models",
      onboardingOpen: false,
      dashboardSummary: null,
    });
    useProjectStore.setState({
      projects: [],
      projectsLoading: false,
      activeProjectId: null,
      projectDetail: null,
      papers: [],
      papersLoading: false,
      selectedPaperId: null,
      selectedPaperDetail: null,
      activeDownloads: {},
      downloadProgress: null,
      batchSnapshotsByProject: {},
    });
    vi.spyOn(api, "getBootstrapState").mockResolvedValue(mockBootstrap);
    vi.spyOn(api, "listProjects").mockResolvedValue([]);
    vi.spyOn(api, "listEasyScholarMetricCatalog").mockResolvedValue([]);
    vi.spyOn(api, "listActiveDownloads").mockResolvedValue([]);
    vi.spyOn(api, "getDashboardSummary").mockResolvedValue(mockDashboard);
    vi.spyOn(api, "previewTemplatePrompt").mockResolvedValue({
      systemPrompt: "Backend Prompt Preview",
      userPromptSample: "",
      schemaExampleJson: "{}",
    });
    vi.spyOn(api, "getAppRuntimeInfo").mockResolvedValue({
      appVersion: "1.0.1",
      os: "macos",
      arch: "aarch64",
      appDataDir: "/tmp/scholarmind-data",
      logDir: "/tmp/scholarmind-logs",
      autoCheckUpdates: true,
      updateFeedUrl: "",
      defaultUpdateFeedUrl:
        "https://github.com/yudaleng/ScholarMind/releases/latest/download/latest.json",
      officialReleasesPageUrl:
        "https://github.com/yudaleng/ScholarMind/releases",
      lastUpdateCheckAt: null,
    });
    vi.spyOn(api, "checkAppUpdate").mockResolvedValue({
      status: "no_release",
      currentVersion: "1.0.1",
      latestVersion: null,
      releaseName: null,
      releaseNotes: null,
      publishedAt: null,
      downloadUrl: null,
      releasePageUrl: "https://github.com/yudaleng/ScholarMind/releases",
      matchedAssetName: null,
      checkedAt: 1700000000,
      message: "当前仓库尚未发布正式版本，已处于最新本机版本",
    });
    vi.spyOn(api, "onPubMedDownloadProgress").mockResolvedValue(() => {});
    vi.spyOn(api, "onBatchProgress").mockResolvedValue(() => {});
    vi.spyOn(api, "onBatchState").mockResolvedValue(() => {});
    vi.spyOn(api, "onBatchLog").mockResolvedValue(() => {});
    vi.spyOn(api, "onCloseRequestedWhileRunning").mockResolvedValue(() => {});
    vi.spyOn(api, "onWindowFileDrop").mockResolvedValue(() => {});
  });

  it("lands on Dashboard, renders dual model chips, templates, and 6-tab settings navigation", async () => {
    const user = userEvent.setup();
    render(<App />);

    // Default landing is Dashboard with global stats
    await waitFor(() => {
      expect(
        screen.getByRole("heading", { name: "首页工作台" }),
      ).toBeInTheDocument();
      expect(screen.getByText("42")).toBeInTheDocument();
    });

    // Dual model slots visible in sidebar chips
    expect(screen.getByText("Qwen/Qwen2.5-7B-Instruct")).toBeInTheDocument();
    expect(screen.getByText("deepseek-ai/DeepSeek-V3.2")).toBeInTheDocument();

    // Navigate to Template Center
    await user.click(screen.getByRole("button", { name: "模板中心" }));
    await waitFor(() => {
      expect(
        screen.getByRole("heading", { name: "通用科研摘要精读" }),
      ).toBeInTheDocument();
      expect(screen.getByText("background_problem")).toBeInTheDocument();
    });

    // Navigate to consolidated 6-tab Settings
    await user.click(screen.getByRole("button", { name: /设置/ }));
    await waitFor(() => {
      expect(screen.getByText("已配置接入商")).toBeInTheDocument();
      expect(screen.getAllByText("硅基流动").length).toBeGreaterThan(0);
    });

    // Navigate to Backup & Migration tab inside Settings
    await user.click(screen.getByRole("tab", { name: "备份与迁移" }));
    await waitFor(() => {
      expect(
        screen.getByText("零密钥便携归档设计（安全可分享）"),
      ).toBeInTheDocument();
      expect(screen.getByText("一键导出整库备份")).toBeInTheDocument();
    });

    // Navigate to Appearance & Updates combined tab inside Settings
    await user.click(screen.getByRole("tab", { name: "外观与更新" }));
    await waitFor(() => {
      expect(screen.getByText("ScholarMind Desktop")).toBeInTheDocument();
      expect(screen.getByText("立即检查更新")).toBeInTheDocument();
    });
  });

  it("opens onboarding wizard automatically ONLY when onboardingCompleted is false and no providers exist (M10)", async () => {
    vi.spyOn(api, "getBootstrapState").mockResolvedValue({
      ...mockBootstrap,
      providers: [],
      settings: {
        ...mockBootstrap.settings,
        onboardingCompleted: false,
      },
    });

    render(<App />);

    await waitFor(() => {
      expect(
        screen.getByText("欢迎使用 ScholarMind 桌面工作台"),
      ).toBeInTheDocument();
    });
  });
});
