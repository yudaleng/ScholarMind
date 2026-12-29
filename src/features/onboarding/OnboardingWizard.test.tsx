import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@/components/ui/toast";
import { OnboardingWizard } from "@/features/onboarding/OnboardingWizard";
import "@/i18n";
import { api } from "@/lib/tauri";
import { useAppStore } from "@/stores/useAppStore";
import type { AppSettings, ProviderDto, SecretBackendStatus } from "@/types/ipc";

const baseSettings: AppSettings = {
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
  theme: "system",
  language: "zh-CN",
  onboardingCompleted: false,
  autoCheckUpdates: true,
  updateFeedUrl: "",
  lastUpdateCheckAt: null,
};

const savedProvider: ProviderDto = {
  id: "prov-sf",
  preset: "siliconflow",
  name: "硅基流动 (SiliconFlow)",
  baseUrl: "https://api.siliconflow.cn/v1",
  supportsModelsApi: true,
  enabledModels: ["Qwen/Qwen2.5-7B-Instruct"],
  manualModels: [],
  modelPricing: {},
  isEnabled: true,
  sortOrder: 0,
  hasApiKey: true,
  requiresApiKey: true,
  createdAt: 1,
  updatedAt: 1,
};

const mockSecretStatus: SecretBackendStatus = {
  activeBackend: "os_keychain",
  preferredBackend: "auto",
  osKeychainAvailable: true,
  fallbackReason: null,
  vaultMode: "machine_derived",
  vaultLocked: false,
  vaultFileExists: false,
};

describe("OnboardingWizard step progression (P0-2 regression)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useAppStore.setState({
      loading: false,
      initialized: true,
      onboardingOpen: true,
      settings: baseSettings,
      providers: [],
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
      secretBackend: mockSecretStatus,
    });

    vi.spyOn(api, "saveProvider").mockResolvedValue(savedProvider);
    vi.spyOn(api, "listProviders").mockResolvedValue([savedProvider]);
    vi.spyOn(api, "getSecretBackendStatus").mockResolvedValue(mockSecretStatus);
    vi.spyOn(api, "updateAppSettings").mockImplementation(async (patch) => {
      const current = useAppStore.getState().settings;
      return {
        ...current,
        queryGenerationSlot:
          patch.queryGenerationSlot !== undefined
            ? patch.queryGenerationSlot
            : current.queryGenerationSlot,
        batchAnalysisSlot:
          patch.batchAnalysisSlot !== undefined
            ? patch.batchAnalysisSlot
            : current.batchAnalysisSlot,
        pubmedEmail: patch.pubmedEmail ?? current.pubmedEmail,
        onboardingCompleted:
          patch.onboardingCompleted ?? current.onboardingCompleted,
      };
    });
  });

  it("advances cleanly from Step 1 -> Step 2 -> Step 3 -> Finish without kicking back to Step 1", async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <OnboardingWizard />
      </ToastProvider>,
    );

    // Step 1: enter API Key and click Next (triggers saveProvider + updateSettings store mutations!)
    const keyInput = screen.getByLabelText(/API Key/);
    await user.type(keyInput, "sk-test-wizard-123");
    await user.click(screen.getByRole("button", { name: /下一步/ }));

    // Must arrive at Step 2 and stay on Step 2!
    await waitFor(() => {
      expect(screen.getByLabelText(/PubMed 联系邮箱/)).toBeInTheDocument();
    });

    // Step 2: enter PubMed email and click Next (triggers updateSettings store mutation!)
    await user.type(
      screen.getByLabelText(/PubMed 联系邮箱/),
      "researcher@lab.edu",
    );
    await user.click(screen.getByRole("button", { name: /下一步/ }));

    // Must arrive at Step 3 and display Finish button!
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /进入工作台/ }),
      ).toBeInTheDocument();
    });

    // Step 3: click Finish -> onboarding closes and completes
    await user.click(screen.getByRole("button", { name: /进入工作台/ }));
    await waitFor(() => {
      expect(useAppStore.getState().onboardingOpen).toBe(false);
      expect(useAppStore.getState().settings.onboardingCompleted).toBe(true);
    });
  });

  it("persists onboardingCompleted=true when dismissed via Escape key (M10)", async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <OnboardingWizard />
      </ToastProvider>,
    );

    expect(
      screen.getByText("欢迎使用 ScholarMind 桌面工作台"),
    ).toBeInTheDocument();

    await user.keyboard("{Escape}");

    await waitFor(() => {
      expect(useAppStore.getState().onboardingOpen).toBe(false);
      expect(useAppStore.getState().settings.onboardingCompleted).toBe(true);
    });
  });
});
