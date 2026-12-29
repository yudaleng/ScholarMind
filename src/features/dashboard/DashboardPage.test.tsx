import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@/components/ui/toast";
import { DashboardPage } from "@/features/dashboard/DashboardPage";
import { api } from "@/lib/tauri";
import { useAppStore } from "@/stores/useAppStore";
import { useProjectStore } from "@/stores/useProjectStore";
import type { DashboardSummaryDto, ProviderDto } from "@/types/ipc";

const mockProvider: ProviderDto = {
  id: "prov-1",
  preset: "siliconflow",
  name: "硅基流动",
  baseUrl: "https://api.siliconflow.cn/v1",
  supportsModelsApi: true,
  enabledModels: ["deepseek-ai/DeepSeek-V3.2"],
  manualModels: [],
  modelPricing: {},
  isEnabled: true,
  sortOrder: 0,
  hasApiKey: true,
  requiresApiKey: true,
  createdAt: 1,
  updatedAt: 1,
};

const mockSummary: DashboardSummaryDto = {
  totalUniquePapers: 128,
  totalCachedJournals: 34,
  totalCacheReusedAnalyses: 29,
  activeDownloads: [
    {
      projectId: "proj-dl",
      fetched: 12,
      target: 50,
      insertedNew: 10,
      deduplicatedMerged: 2,
      reusedCache: 1,
      status: "running",
      message: "正在拉取 PubMed 第 1 批",
    },
  ],
  activeBatches: [
    {
      projectId: "proj-batch",
      status: "paused",
      pauseReason: "app_restarted",
      activeStage: "analysis",
      metricsTotal: 5,
      metricsDone: 5,
      metricsSkipped: false,
      analysisTotal: 20,
      analysisDone: 8,
      runQueueTotal: 20,
      runQueueDone: 8,
      projectTotalPapers: 20,
      projectSucceededTotal: 8,
      succeededCount: 7,
      cachedCount: 1,
      failedCount: 0,
      unknownBilledCount: 0,
      currentPaperTitle: null,
      totalPromptTokens: 4000,
      totalCompletionTokens: 1200,
      estimatedCostUsd: 0.015,
      costCurrency: "CNY",
      costByCurrency: { CNY: 0.12 },
      topFailureReasons: [],
      logs: [],
    },
  ],
  recentProjects: [
    {
      id: "proj-batch",
      name: "肠道菌群免疫研究",
      description: "",
      sourceMode: "pubmed_online",
      queryQuestion: "gut microbiota PD-1",
      aiGeneratedQuery: null,
      executedQuery: '"gut microbiota"[Title/Abstract]',
      pubmedHitCount: 120,
      downloadLimit: 20,
      templateId: "tpl-1",
      templateVersion: 1,
      templateName: "通用精读",
      selectedMetrics: ["sciif"],
      includeTranslation: true,
      status: "paused",
      pauseReason: "app_restarted",
      paperCount: 20,
      analyzedCount: 8,
      translatedCount: 8,
      reusedCacheCount: 1,
      includeCount: 0,
      excludeCount: 0,
      maybeCount: 0,
      unreviewedCount: 20,
      costByCurrency: { CNY: 0.12, USD: 0.03 },
      createdAt: 1700000000,
      updatedAt: 1700000500,
    },
    {
      id: "proj-dl",
      name: "肿瘤微环境下载中",
      description: "",
      sourceMode: "pubmed_online",
      queryQuestion: null,
      aiGeneratedQuery: null,
      executedQuery: null,
      pubmedHitCount: 50,
      downloadLimit: 50,
      templateId: "tpl-1",
      templateVersion: 1,
      templateName: "通用精读",
      selectedMetrics: [],
      includeTranslation: true,
      status: "downloading",
      pauseReason: null,
      paperCount: 12,
      analyzedCount: 0,
      translatedCount: 0,
      reusedCacheCount: 0,
      includeCount: 0,
      excludeCount: 0,
      maybeCount: 0,
      unreviewedCount: 12,
      costByCurrency: {},
      createdAt: 1700000000,
      updatedAt: 1700000600,
    },
  ],
};

describe("DashboardPage", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(api, "getDashboardSummary").mockResolvedValue(mockSummary);
    vi.spyOn(api, "listActiveDownloads").mockResolvedValue(
      mockSummary.activeDownloads,
    );
    useProjectStore.setState({
      projects: mockSummary.recentProjects,
      activeDownloads: {},
      batchSnapshotsByProject: {},
    });
  });

  it("renders 3 global stats, active download, paused AI batch, and hides setup banner when AI is configured", async () => {
    useAppStore.setState({
      providers: [mockProvider],
      settings: {
        ...useAppStore.getState().settings,
        batchAnalysisSlot: {
          providerId: "prov-1",
          modelId: "deepseek-ai/DeepSeek-V3.2",
        },
      },
      dashboardSummary: null,
    });

    render(
      <ToastProvider>
        <DashboardPage />
      </ToastProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("128")).toBeInTheDocument();
      expect(screen.getByText("34")).toBeInTheDocument();
      expect(screen.getByText("29")).toBeInTheDocument();
    });

    // Active download & paused batch cards rendered
    expect(screen.getByText("PubMed 下载中")).toBeInTheDocument();
    expect(screen.getByText("12 / 50")).toBeInTheDocument();
    expect(screen.getByText("已暂停待续跑")).toBeInTheDocument();
    expect(
      screen.getByText("应用重启后已自动暂停未完成任务，防止静默扣费"),
    ).toBeInTheDocument();
    expect(screen.getByText("¥0.120 + $0.030")).toBeInTheDocument();

    // Setup reminder banner is completely hidden when configured
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("shows compact amber setup reminder banner when AI provider/slot is missing", async () => {
    useAppStore.setState({
      providers: [],
      settings: {
        ...useAppStore.getState().settings,
        batchAnalysisSlot: null,
      },
      dashboardSummary: null,
    });

    render(
      <ToastProvider>
        <DashboardPage />
      </ToastProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole("status")).toBeInTheDocument();
      expect(screen.getByText(/尚未配置 AI 分析模型/)).toBeInTheDocument();
    });
  });
});
