import { beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_REVIEW_FILTER } from "@/lib/reviewHelpers";
import { api } from "@/lib/tauri";
import { useProjectStore } from "@/stores/useProjectStore";
import type {
  ProjectDetailDto,
  ProjectSummaryDto,
  ReviewPaperRowDto,
} from "@/types/ipc";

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
  selectedMetrics: ["sciif", "xdu"],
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

const sampleRow: ReviewPaperRowDto = {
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
  analysisStatus: "reused_cache",
  isEdited: false,
  impactFactor: 58.7,
  selectedMetricsValues: { sciif: "58.7", xdu: "A类" },
  effectiveFields: { core_conclusion: "AI original" },
  createdAt: 1,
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
      reviewFilter: { ...DEFAULT_REVIEW_FILTER },
      selectedPaperIds: [],
      selectedPaperId: null,
      selectedPaperDetail: null,
      selectedPaperAnalysis: null,
      paperDetailLoading: false,
      downloadProgress: null,
    });
  });

  it("loads projects, selects first active project, and refreshes detail & review rows", async () => {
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
    vi.spyOn(api, "listReviewPapers").mockResolvedValue([sampleRow]);

    await useProjectStore.getState().loadProjects();

    const state = useProjectStore.getState();
    expect(state.projects).toHaveLength(1);
    expect(state.activeProjectId).toBe("proj-1");
    expect(state.projectDetail?.quality.overallCompleteness).toBe(90);
    expect(state.papers).toHaveLength(1);
    expect(state.papers[0]?.reusedFromCache).toBe(true);
    expect(state.papers[0]?.impactFactor).toBe(58.7);
  });

  it("updates screening counts and applies CoW manual edits & reset cleanly", async () => {
    useProjectStore.setState({
      projects: [sampleProject],
      activeProjectId: "proj-1",
      projectDetail: sampleDetail,
      papers: [sampleRow],
      selectedPaperId: "paper-1",
    });

    vi.spyOn(api, "updatePaperScreening").mockResolvedValue({
      updatedCount: 1,
      includeCount: 1,
      excludeCount: 0,
      maybeCount: 0,
      unreviewedCount: 1,
    });

    await useProjectStore
      .getState()
      .updateScreening(["paper-1"], "include", "强相关");

    expect(useProjectStore.getState().papers[0]?.screeningStatus).toBe(
      "include",
    );
    expect(useProjectStore.getState().papers[0]?.screeningNote).toBe("强相关");
    expect(useProjectStore.getState().projectDetail?.project.includeCount).toBe(
      1,
    );

    vi.spyOn(api, "savePaperAnalysisEdits").mockResolvedValue({
      id: "ana-cow-2",
      paperId: "paper-1",
      projectId: "proj-1",
      templateId: "tpl-1",
      templateVersion: 1,
      providerId: "prov-1",
      modelId: "deepseek",
      status: "succeeded",
      attempts: 1,
      rawResponse: "raw",
      structuredJson: { core_conclusion: "AI original" },
      editedJson: { core_conclusion: "Human edited" },
      promptTokens: 100,
      completionTokens: 50,
      estimatedCostUsd: 0.001,
      errorCode: null,
      errorMessage: null,
      updatedAt: 10,
    });

    await useProjectStore
      .getState()
      .savePaperEdits("paper-1", { core_conclusion: "Human edited" });

    const afterEdit = useProjectStore.getState();
    expect(afterEdit.papers[0]?.isEdited).toBe(true);
    expect(afterEdit.papers[0]?.reusedFromCache).toBe(false);
    expect(afterEdit.papers[0]?.effectiveFields.core_conclusion).toBe(
      "Human edited",
    );

    vi.spyOn(api, "resetPaperAnalysisEdits").mockResolvedValue({
      id: "ana-cow-2",
      paperId: "paper-1",
      projectId: "proj-1",
      templateId: "tpl-1",
      templateVersion: 1,
      providerId: "prov-1",
      modelId: "deepseek",
      status: "succeeded",
      attempts: 1,
      rawResponse: "raw",
      structuredJson: { core_conclusion: "AI original" },
      editedJson: null,
      promptTokens: 100,
      completionTokens: 50,
      estimatedCostUsd: 0.001,
      errorCode: null,
      errorMessage: null,
      updatedAt: 11,
    });

    await useProjectStore.getState().resetPaperEdits("paper-1");
    expect(useProjectStore.getState().papers[0]?.isEdited).toBe(false);
    expect(
      useProjectStore.getState().papers[0]?.effectiveFields.core_conclusion,
    ).toBe("AI original");
  });

  it("creates and deletes projects cleanly", async () => {
    vi.spyOn(api, "createProject").mockResolvedValue(sampleProject);
    vi.spyOn(api, "listProjects")
      .mockResolvedValueOnce([sampleProject])
      .mockResolvedValueOnce([]);
    vi.spyOn(api, "getProjectDetail").mockResolvedValue(sampleDetail);
    vi.spyOn(api, "listReviewPapers").mockResolvedValue([]);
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
