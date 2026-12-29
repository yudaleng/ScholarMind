import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/tauri";
import { useProjectStore } from "@/stores/useProjectStore";
import type { ProjectDetailDto, ProjectSummaryDto } from "@/types/ipc";

const sampleProject: ProjectSummaryDto = {
  id: "proj-1",
  name: "肿瘤免疫初筛",
  description: "2024-2025 文献",
  sourceMode: "pubmed_online",
  queryQuestion: null,
  aiGeneratedQuery: null,
  executedQuery: "immunotherapy[Title/Abstract]",
  pubmedHitCount: 120,
  downloadLimit: 20,
  templateId: "tpl-1",
  templateVersion: 1,
  templateName: "通用科研摘要精读",
  selectedMetrics: [],
  status: "idle",
  pauseReason: null,
  paperCount: 2,
  analyzedCount: 1,
  reusedCacheCount: 1,
  includeCount: 0,
  excludeCount: 0,
  maybeCount: 0,
  unreviewedCount: 2,
  createdAt: 1,
  updatedAt: 2,
};

const sampleDetail: ProjectDetailDto = {
  project: sampleProject,
  quality: {
    totalPapers: 2,
    reusedCacheCount: 1,
    sourceBreakdown: { pubmed_online: 2 },
    titleCovered: 2,
    authorsCovered: 2,
    journalCovered: 2,
    doiCovered: 2,
    abstractCovered: 1,
    titleMissing: 0,
    authorsMissing: 0,
    journalMissing: 0,
    doiMissing: 0,
    abstractMissing: 1,
    titleRate: 100,
    authorsRate: 100,
    journalRate: 100,
    doiRate: 100,
    abstractRate: 50,
    overallCompleteness: 90,
  },
};

describe("useProjectStore", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useProjectStore.setState({
      projects: [],
      projectsLoading: false,
      activeProjectId: null,
      projectDetail: null,
      papers: [],
      papersLoading: false,
      searchText: "",
      sourceFilter: "all",
      sortBy: "imported_desc",
      selectedPaperId: null,
      selectedPaperDetail: null,
      paperDetailLoading: false,
      downloadProgress: null,
    });
  });

  it("loads projects, selects first active project, and refreshes detail & papers", async () => {
    vi.spyOn(api, "listProjects").mockResolvedValue([sampleProject]);
    vi.spyOn(api, "getProjectDetail").mockResolvedValue(sampleDetail);
    vi.spyOn(api, "getProjectJournalMetrics").mockResolvedValue({});
    vi.spyOn(api, "getBatchRuntimeStatus").mockResolvedValue({
      projectId: "proj-1",
      status: "idle",
      pauseReason: null,
      activeStage: "idle",
      metricsTotal: 0,
      metricsDone: 0,
      metricsSkipped: false,
      analysisTotal: 0,
      analysisDone: 0,
      succeededCount: 0,
      cachedCount: 1,
      failedCount: 0,
      unknownBilledCount: 0,
      currentPaperTitle: null,
      totalPromptTokens: 0,
      totalCompletionTokens: 0,
      estimatedCostUsd: 0,
      topFailureReasons: [],
      logs: [],
    });
    vi.spyOn(api, "listProjectPapers").mockResolvedValue([
      {
        paperId: "paper-1",
        projectPaperId: "pp-1",
        title: "Sample Paper",
        authors: ["Alice Lin"],
        journalFull: "Nature Medicine",
        journalAbbr: "Nat Med",
        publicationYear: 2025,
        doi: "10.1038/test",
        pmid: "39000001",
        hasAbstract: true,
        sourceType: "pubmed_online",
        sourceFile: null,
        screeningStatus: "unreviewed",
        screeningNote: null,
        reusedFromCache: true,
        activeAnalysisId: "ana-1",
        analysisStatus: "succeeded",
        createdAt: 1,
      },
    ]);

    await useProjectStore.getState().loadProjects();

    const state = useProjectStore.getState();
    expect(state.projects).toHaveLength(1);
    expect(state.activeProjectId).toBe("proj-1");
    expect(state.projectDetail?.quality.overallCompleteness).toBe(90);
    expect(state.papers).toHaveLength(1);
    expect(state.papers[0]?.reusedFromCache).toBe(true);
  });

  it("creates and deletes projects cleanly", async () => {
    vi.spyOn(api, "createProject").mockResolvedValue(sampleProject);
    vi.spyOn(api, "listProjects")
      .mockResolvedValueOnce([sampleProject])
      .mockResolvedValueOnce([]);
    vi.spyOn(api, "getProjectDetail").mockResolvedValue(sampleDetail);
    vi.spyOn(api, "listProjectPapers").mockResolvedValue([]);
    vi.spyOn(api, "getProjectJournalMetrics").mockResolvedValue({});
    vi.spyOn(api, "getBatchRuntimeStatus").mockResolvedValue({
      projectId: "proj-1",
      status: "idle",
      pauseReason: null,
      activeStage: "idle",
      metricsTotal: 0,
      metricsDone: 0,
      metricsSkipped: false,
      analysisTotal: 0,
      analysisDone: 0,
      succeededCount: 0,
      cachedCount: 0,
      failedCount: 0,
      unknownBilledCount: 0,
      currentPaperTitle: null,
      totalPromptTokens: 0,
      totalCompletionTokens: 0,
      estimatedCostUsd: 0,
      topFailureReasons: [],
      logs: [],
    });
    vi.spyOn(api, "deleteProject").mockResolvedValue(undefined);

    await useProjectStore.getState().createProject({ name: "肿瘤免疫初筛" });
    expect(useProjectStore.getState().activeProjectId).toBe("proj-1");

    await useProjectStore.getState().deleteProject("proj-1");
    expect(useProjectStore.getState().projects).toHaveLength(0);
    expect(useProjectStore.getState().activeProjectId).toBeNull();
  });

  it("caps live batch logs to 200 entries in memory", () => {
    useProjectStore.setState({
      activeProjectId: "proj-1",
      batchSnapshot: {
        projectId: "proj-1",
        status: "running",
        pauseReason: null,
        activeStage: "analysis",
        metricsTotal: 0,
        metricsDone: 0,
        metricsSkipped: true,
        analysisTotal: 250,
        analysisDone: 0,
        succeededCount: 0,
        cachedCount: 0,
        failedCount: 0,
        unknownBilledCount: 0,
        currentPaperTitle: null,
        totalPromptTokens: 0,
        totalCompletionTokens: 0,
        estimatedCostUsd: 0,
        topFailureReasons: [],
        logs: [],
      },
    });

    for (let i = 0; i < 225; i++) {
      useProjectStore.getState().appendBatchLog("proj-1", {
        timestamp: i,
        level: "info",
        stage: "analysis",
        message: `log-${i}`,
      });
    }

    const logs = useProjectStore.getState().batchSnapshot?.logs ?? [];
    expect(logs).toHaveLength(200);
    expect(logs[0]?.message).toBe("log-25");
    expect(logs[199]?.message).toBe("log-224");
  });
});
