import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@/components/ui/toast";
import { PaperReaderModal } from "@/features/workspace/PaperReaderModal";
import { api } from "@/lib/tauri";
import { useAppStore } from "@/stores/useAppStore";
import { useProjectStore } from "@/stores/useProjectStore";
import type {
  AnalysisDetailDto,
  ProjectDetailDto,
  ProjectPaperDetailDto,
  ReviewPaperRowDto,
  TemplateDto,
} from "@/types/ipc";

const mockTemplate: TemplateDto = {
  id: "tpl-1",
  slug: "general",
  name: "通用科研精读",
  version: 1,
  isBuiltin: true,
  description: "",
  outputLanguage: "zh-CN",
  fields: [
    {
      key: "conclusion",
      label: "核心结论",
      description: "",
      dataType: "text",
      required: true,
    },
  ],
  customInstructions: null,
  createdAt: 1,
  updatedAt: 1,
};

const rows: ReviewPaperRowDto[] = [
  {
    paperId: "p-1",
    projectPaperId: "pp-1",
    title: "Paper One Title",
    authors: ["Author A"],
    journalFull: "Nature",
    journalAbbr: "Nature",
    publicationYear: 2024,
    doi: "10.1000/p1",
    pmid: "10001",
    hasAbstract: true,
    sourceType: "pubmed",
    sourceFile: null,
    screeningStatus: "unreviewed",
    screeningNote: "初始备注",
    reusedFromCache: false,
    activeAnalysisId: "a-1",
    analysisStatus: "succeeded",
    isEdited: false,
    impactFactor: 50,
    selectedMetricsValues: {},
    effectiveFields: { conclusion: "第一篇结论" },
    titleZh: "第一篇中文标题",
    abstractZh: "第一篇中文摘要",
    createdAt: 1,
  },
  {
    paperId: "p-2",
    projectPaperId: "pp-2",
    title: "Paper Two Title",
    authors: ["Author B"],
    journalFull: "Science",
    journalAbbr: "Science",
    publicationYear: 2025,
    doi: "10.1000/p2",
    pmid: "10002",
    hasAbstract: true,
    sourceType: "pubmed",
    sourceFile: null,
    screeningStatus: "unreviewed",
    screeningNote: "",
    reusedFromCache: false,
    activeAnalysisId: "a-2",
    analysisStatus: "succeeded",
    isEdited: false,
    impactFactor: 45,
    selectedMetricsValues: {},
    effectiveFields: { conclusion: "第二篇结论" },
    titleZh: "第二篇中文标题",
    abstractZh: "第二篇中文摘要",
    createdAt: 2,
  },
];

const detailsMap: Record<string, ProjectPaperDetailDto> = {
  "p-1": {
    paperId: "p-1",
    projectPaperId: "pp-1",
    title: "Paper One Title",
    authors: ["Author A"],
    journalFull: "Nature",
    journalAbbr: "Nature",
    publicationYear: 2024,
    doi: "10.1000/p1",
    pmid: "10001",
    keywords: [],
    abstractText: "Paper one original abstract.",
    extraFields: {},
    sourceType: "pubmed",
    sourceFile: null,
    screeningStatus: "unreviewed",
    screeningNote: "初始备注",
    reusedFromCache: false,
    analysisSummary: null,
    createdAt: 1,
    updatedAt: 1,
  },
  "p-2": {
    paperId: "p-2",
    projectPaperId: "pp-2",
    title: "Paper Two Title",
    authors: ["Author B"],
    journalFull: "Science",
    journalAbbr: "Science",
    publicationYear: 2025,
    doi: "10.1000/p2",
    pmid: "10002",
    keywords: [],
    abstractText: "Paper two original abstract.",
    extraFields: {},
    sourceType: "pubmed",
    sourceFile: null,
    screeningStatus: "unreviewed",
    screeningNote: "",
    reusedFromCache: false,
    analysisSummary: null,
    createdAt: 2,
    updatedAt: 2,
  },
};

const analysesMap: Record<string, AnalysisDetailDto> = {
  "p-1": {
    id: "a-1",
    paperId: "p-1",
    projectId: "proj-1",
    templateId: "tpl-1",
    templateVersion: 1,
    providerId: "prov-1",
    modelId: "gpt-4o-mini",
    status: "succeeded",
    attempts: 1,
    rawResponse: '{"conclusion":"第一篇结论"}',
    structuredJson: { conclusion: "第一篇结论" },
    editedJson: null,
    titleZh: "第一篇中文标题",
    abstractZh: "第一篇中文摘要",
    hasManualEdits: false,
    promptTokens: 100,
    completionTokens: 50,
    estimatedCostUsd: 0.001,
    errorCode: null,
    errorMessage: null,
    updatedAt: 1,
  },
  "p-2": {
    id: "a-2",
    paperId: "p-2",
    projectId: "proj-1",
    templateId: "tpl-1",
    templateVersion: 1,
    providerId: "prov-1",
    modelId: "gpt-4o-mini",
    status: "succeeded",
    attempts: 1,
    rawResponse: '{"conclusion":"第二篇结论"}',
    structuredJson: { conclusion: "第二篇结论" },
    editedJson: null,
    titleZh: "第二篇中文标题",
    abstractZh: "第二篇中文摘要",
    hasManualEdits: false,
    promptTokens: 100,
    completionTokens: 50,
    estimatedCostUsd: 0.001,
    errorCode: null,
    errorMessage: null,
    updatedAt: 2,
  },
};

const mockProjectDetail: ProjectDetailDto = {
  project: {
    id: "proj-1",
    name: "测试项目",
    description: "",
    sourceMode: "pubmed_online",
    queryQuestion: null,
    aiGeneratedQuery: null,
    executedQuery: null,
    pubmedHitCount: 2,
    downloadLimit: 20,
    templateId: "tpl-1",
    templateVersion: 1,
    templateName: "通用科研精读",
    selectedMetrics: [],
    status: "idle",
    pauseReason: null,
    paperCount: 2,
    analyzedCount: 2,
    reusedCacheCount: 0,
    includeCount: 0,
    excludeCount: 0,
    maybeCount: 0,
    unreviewedCount: 2,
    createdAt: 1,
    updatedAt: 2,
  },
  quality: {
    totalPapers: 2,
    reusedCacheCount: 0,
    sourceBreakdown: { pubmed: 2 },
    titleCovered: 2,
    authorsCovered: 2,
    journalCovered: 2,
    doiCovered: 2,
    abstractCovered: 2,
    titleMissing: 0,
    authorsMissing: 0,
    journalMissing: 0,
    doiMissing: 0,
    abstractMissing: 0,
    titleRate: 100,
    authorsRate: 100,
    journalRate: 100,
    doiRate: 100,
    abstractRate: 100,
    overallCompleteness: 100,
  },
  boundTemplate: mockTemplate,
};

describe("PaperReaderModal", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useAppStore.setState({
      settings: {
        ...useAppStore.getState().settings,
        enableScreeningMode: false,
      },
      metricCatalog: [],
    });
    useProjectStore.setState({
      activeProjectId: "proj-1",
      projectDetail: mockProjectDetail,
      papers: rows,
      selectedPaperId: "p-1",
      selectedPaperDetail: detailsMap["p-1"]!,
      selectedPaperAnalysis: analysesMap["p-1"]!,
      paperDetailLoading: false,
      journalMetrics: {},
    });

    vi.spyOn(api, "getProjectPaperDetail").mockImplementation(
      async (_pid, paperId) => detailsMap[paperId]!,
    );
    vi.spyOn(api, "getPaperAnalysisDetail").mockImplementation(
      async (_pid, paperId) => analysesMap[paperId] ?? null,
    );
    vi.spyOn(api, "updatePaperScreening").mockResolvedValue({
      updatedCount: 1,
      includeCount: 0,
      excludeCount: 0,
      maybeCount: 0,
      unreviewedCount: 2,
    });
  });

  it("renders two-column reader, hides screening bar by default, navigates prev/next via button & ArrowRight, and auto-saves dirty note before switching (L4)", async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <PaperReaderModal open onOpenChange={vi.fn()} />
      </ToastProvider>,
    );

    // Two-column content rendered
    expect(
      screen.getByRole("heading", { name: "Paper One Title" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Paper one original abstract.")).toBeInTheDocument();
    expect(screen.getByText("第一篇结论")).toBeInTheDocument();
    expect(screen.getByText("第 1 / 2 篇")).toBeInTheDocument();

    // Screening bar hidden by default
    expect(screen.queryByText("纳入(1)")).not.toBeInTheDocument();

    // Edit personal note (dirty) then click Next -> must auto-save note before switching to p-2
    const noteBox = screen.getByLabelText("个人阅读备注");
    await user.clear(noteBox);
    await user.type(noteBox, "重要参考文献");

    await user.click(screen.getByRole("button", { name: /下一篇/ }));

    await waitFor(() => {
      expect(api.updatePaperScreening).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: "proj-1",
          paperIds: ["p-1"],
          screeningNote: "重要参考文献",
        }),
      );
      expect(
        screen.getByRole("heading", { name: "Paper Two Title" }),
      ).toBeInTheDocument();
      expect(screen.getByText("第 2 / 2 篇")).toBeInTheDocument();
    });

    // Navigate back using ArrowLeft keyboard shortcut
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    await waitFor(() => {
      expect(
        screen.getByRole("heading", { name: "Paper One Title" }),
      ).toBeInTheDocument();
    });
  });

  it("shows screening bar and auto-advance toggle when enableScreeningMode is ON", () => {
    useAppStore.setState({
      settings: {
        ...useAppStore.getState().settings,
        enableScreeningMode: true,
      },
    });

    render(
      <ToastProvider>
        <PaperReaderModal open onOpenChange={vi.fn()} />
      </ToastProvider>,
    );

    expect(screen.getByText("纳入(1)")).toBeInTheDocument();
    expect(screen.getByText("排除(2)")).toBeInTheDocument();
    expect(
      screen.getByRole("switch", { name: "打标后自动翻下一篇" }),
    ).toBeInTheDocument();
  });

  it("renders EasyScholar metrics when journalMetrics is keyed by paperId (P1-1) and sends empty string when clearing manual translations (P1-6)", async () => {
    const user = userEvent.setup();
    useAppStore.setState({
      metricCatalog: [
        {
          key: "sciif",
          label: "SCI 影响因子",
          category: "international",
          categoryLabel: "国际标准",
          recommended: true,
        },
        {
          key: "sciUp",
          label: "中科院升级版大类",
          category: "china",
          categoryLabel: "中国标准",
          recommended: true,
        },
      ],
    });
    useProjectStore.setState({
      journalMetrics: {
        "p-1": {
          journalNorm: "nature",
          journalRaw: "Nature",
          issn: "0028-0836",
          eissn: null,
          publisher: "Nature Portfolio",
          subjectArea: null,
          metrics: { sciif: "50.5", sciUp: "1区" },
          fetchedAt: 1,
          expiresAt: 9999999999,
          isExpired: false,
        },
      },
    });
    const saveEditsSpy = vi
      .spyOn(api, "savePaperAnalysisEdits")
      .mockResolvedValue({
        ...analysesMap["p-1"]!,
        editedTitleZh: null,
        editedAbstractZh: null,
      });

    render(
      <ToastProvider>
        <PaperReaderModal
          open
          onOpenChange={vi.fn()}
          displayedPapers={[rows[0]!]}
        />
      </ToastProvider>,
    );

    // P2-2: Counter reflects displayedPapers subset (1 / 1)
    expect(screen.getByText("第 1 / 1 篇")).toBeInTheDocument();

    // P1-1: EasyScholar metrics card rendered via paperId key
    expect(screen.getByText("期刊学术指标（EasyScholar）")).toBeInTheDocument();
    expect(screen.getByText("50.5")).toBeInTheDocument();
    expect(screen.getByText("1区")).toBeInTheDocument();

    // P1-6: Clearing title translation sends "" (NOT null)
    await user.click(screen.getByRole("button", { name: "编辑中文标题" }));
    const titleInput = screen.getByPlaceholderText("输入中文标题译文…");
    await user.clear(titleInput);
    await user.click(screen.getByRole("button", { name: /保存译文/ }));

    await waitFor(() => {
      expect(saveEditsSpy).toHaveBeenCalledWith(
        "proj-1",
        "p-1",
        undefined,
        "",
        undefined,
      );
    });

    // P1-6: Clearing abstract translation sends "" (NOT null)
    await user.click(screen.getByRole("button", { name: /编辑译文/ }));
    const absInput = screen.getByPlaceholderText("输入或修订中文摘要译文…");
    await user.clear(absInput);
    await user.click(screen.getByRole("button", { name: /保存中文摘要/ }));

    await waitFor(() => {
      expect(saveEditsSpy).toHaveBeenLastCalledWith(
        "proj-1",
        "p-1",
        undefined,
        undefined,
        "",
      );
    });
  });
});
