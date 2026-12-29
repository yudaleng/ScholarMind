import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import App from "@/App";
import "@/i18n";
import { api } from "@/lib/tauri";
import { useAppStore } from "@/stores/useAppStore";
import { useProjectStore } from "@/stores/useProjectStore";
import type { BootstrapState } from "@/types/ipc";

const mockBootstrap: BootstrapState = {
  appVersion: "1.0.0",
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

describe("ScholarMind App M1 workbench", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useAppStore.setState({
      loading: true,
      initialized: false,
      initError: null,
      activeSection: "workspace",
      activeSettingsTab: "providers",
      onboardingOpen: false,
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
      downloadProgress: null,
    });
    vi.spyOn(api, "getBootstrapState").mockResolvedValue(mockBootstrap);
    vi.spyOn(api, "listProjects").mockResolvedValue([]);
    vi.spyOn(api, "listEasyScholarMetricCatalog").mockResolvedValue([]);
    vi.spyOn(api, "getAppRuntimeInfo").mockResolvedValue({
      appVersion: "1.0.0",
      os: "macos",
      arch: "aarch64",
      appDataDir: "/tmp/scholarmind-data",
      logDir: "/tmp/scholarmind-logs",
      autoCheckUpdates: true,
      updateFeedUrl: "",
      lastUpdateCheckAt: null,
    });
    vi.spyOn(api, "checkAppUpdate").mockResolvedValue({
      status: "unconfigured",
      currentVersion: "1.0.0",
      latestVersion: null,
      releaseName: null,
      releaseNotes: null,
      publishedAt: null,
      downloadUrl: null,
      releasePageUrl: null,
      matchedAssetName: null,
      checkedAt: null,
      message: "当前为本机开发版，填入 Releases 地址后即可开启在线检查",
    });
    vi.spyOn(api, "onPubMedDownloadProgress").mockResolvedValue(() => {});
    vi.spyOn(api, "onBatchProgress").mockResolvedValue(() => {});
    vi.spyOn(api, "onBatchState").mockResolvedValue(() => {});
    vi.spyOn(api, "onBatchLog").mockResolvedValue(() => {});
    vi.spyOn(api, "onCloseRequestedWhileRunning").mockResolvedValue(() => {});
  });

  it("renders workspace readiness, dual model chips, templates, and settings navigation", async () => {
    const user = userEvent.setup();
    render(<App />);

    await waitFor(() => {
      expect(screen.getByText("环境就绪检查")).toBeInTheDocument();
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

    // Navigate to Search & Import and verify PubMed default limit = 20 and Local Import tab
    await user.click(screen.getByRole("button", { name: "检索与导入" }));
    await waitFor(() => {
      expect(screen.getByText("PubMed 在线检索")).toBeInTheDocument();
      expect(screen.getByText("本地多格式导入 (6 种)")).toBeInTheDocument();
      expect(screen.getByDisplayValue("20")).toBeInTheDocument();
    });

    // Navigate to Settings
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

    // Navigate to About & Updates tab inside Settings
    await user.click(screen.getByRole("tab", { name: "关于与更新" }));
    await waitFor(() => {
      expect(screen.getByText("ScholarMind Desktop")).toBeInTheDocument();
      expect(screen.getByText("立即检查更新")).toBeInTheDocument();
    });
  });

  it("opens onboarding wizard automatically on first launch when onboardingCompleted is false", async () => {
    vi.spyOn(api, "getBootstrapState").mockResolvedValue({
      ...mockBootstrap,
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
