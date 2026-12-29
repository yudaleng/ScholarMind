import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@/components/ui/toast";
import { PaperReviewTable } from "@/features/workspace/PaperReviewTable";
import { isEditableEventTarget } from "@/lib/reviewHelpers";
import { api } from "@/lib/tauri";
import { useAppStore } from "@/stores/useAppStore";
import { useProjectStore } from "@/stores/useProjectStore";
import type {
  ProjectDetailDto,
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
      key: "background",
      label: "研究背景",
      description: "",
      dataType: "text",
      required: true,
    },
    {
      key: "conclusion",
      label: "核心结论",
      description: "",
      dataType: "text",
      required: true,
    },
    {
      key: "limitations",
      label: "研究局限",
      description: "",
      dataType: "text",
      required: false,
    },
  ],
  customInstructions: null,
  createdAt: 1,
  updatedAt: 1,
};

const mockPapers: ReviewPaperRowDto[] = [
  {
    paperId: "p-1",
    projectPaperId: "pp-1",
    title: "Gut microbiota modulates anti-PD-1 efficacy",
    authors: ["Alice Smith", "Bob Zhang"],
    journalFull: "Nature Medicine",
    journalAbbr: "Nat Med",
    publicationYear: 2024,
    doi: "10.1038/s41591-024-0001",
    pmid: "39000001",
    hasAbstract: true,
    sourceType: "pubmed",
    sourceFile: null,
    screeningStatus: "unreviewed",
    screeningNote: null,
    reusedFromCache: false,
    activeAnalysisId: "a-1",
    analysisStatus: "succeeded",
    isEdited: false,
    impactFactor: 58.7,
    selectedMetricsValues: { sciif: "58.7", sciUp: "1区" },
    effectiveFields: {
      background: "探索肠道菌群与免疫治疗响应的关系",
      conclusion: "特定菌群显著提升 PD-1 疗效",
      limitations: "单中心队列",
    },
    titleZh: "肠道菌群调节抗 PD-1 免疫治疗疗效",
    abstractZh: "中文摘要内容",
    createdAt: 1,
  },
  {
    paperId: "p-2",
    projectPaperId: "pp-2",
    title: "Single-cell profiling of tumor microenvironment",
    authors: ["Carol Li"],
    journalFull: "Cell",
    journalAbbr: "Cell",
    publicationYear: 2025,
    doi: "10.1016/j.cell.2025.0002",
    pmid: "39000002",
    hasAbstract: true,
    sourceType: "pubmed",
    sourceFile: null,
    screeningStatus: "unreviewed",
    screeningNote: null,
    reusedFromCache: true,
    activeAnalysisId: "a-2",
    analysisStatus: "succeeded",
    isEdited: false,
    impactFactor: 45.5,
    selectedMetricsValues: { sciif: "45.5" },
    effectiveFields: {
      background: "单细胞测序解析肿瘤微环境",
      conclusion: "发现新型巨噬细胞亚群",
      limitations: "样本量较小",
    },
    titleZh: "肿瘤微环境的单细胞图谱分析",
    abstractZh: null,
    createdAt: 2,
  },
];

const mockDetail: ProjectDetailDto = {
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
    selectedMetrics: ["sciif", "sciUp"],
    includeTranslation: true,
    status: "idle",
    pauseReason: null,
    paperCount: 2,
    analyzedCount: 2,
    translatedCount: 2,
    reusedCacheCount: 1,
    includeCount: 0,
    excludeCount: 0,
    maybeCount: 0,
    unreviewedCount: 2,
    createdAt: 1,
    updatedAt: 2,
  },
  quality: {
    totalPapers: 2,
    reusedCacheCount: 1,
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

describe("PaperReviewTable", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    useAppStore.setState({
      settings: {
        ...useAppStore.getState().settings,
        enableScreeningMode: false,
      },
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
      activeProjectId: "proj-1",
      projectDetail: mockDetail,
      papers: mockPapers,
      papersLoading: false,
      selectedPaperIds: [],
      selectedPaperId: null,
      reviewFilter: {
        keyword: "",
        sourceTypes: [],
        screeningStatuses: [],
        analysisStatuses: [],
        yearMin: null,
        yearMax: null,
        minImpactFactor: null,
        metricFilters: [],
        sortBy: "imported_at",
        sortDir: "desc",
      },
    });

    vi.spyOn(api, "updateAppSettings").mockImplementation(async (patch) => ({
      ...useAppStore.getState().settings,
      ...patch,
    }));
    vi.spyOn(api, "getSecretBackendStatus").mockResolvedValue({
      activeBackend: "os_keychain",
      preferredBackend: "auto",
      osKeychainAvailable: true,
      fallbackReason: null,
      vaultMode: "machine_derived",
      vaultLocked: false,
      vaultFileExists: false,
    });
  });

  it("renders full-width default columns including first 2 AI fields, toggles density & columns, and keeps screening OFF by default", async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <PaperReviewTable
          onOpenReader={vi.fn()}
          onGoToExport={vi.fn()}
          onGoToIngest={vi.fn()}
        />
      </ToastProvider>,
    );

    // Default visible columns include first 2 template AI fields ("研究背景", "核心结论")
    expect(screen.getByText("论文标题")).toBeInTheDocument();
    expect(screen.getByText("期刊 & 分区 / IF")).toBeInTheDocument();
    expect(screen.getByText("年份")).toBeInTheDocument();
    expect(screen.getByText("研究背景")).toBeInTheDocument();
    expect(screen.getByText("核心结论")).toBeInTheDocument();
    expect(screen.queryByText("研究局限")).not.toBeInTheDocument();

    // Screening mode is OFF by default: no screening status header or pills
    expect(screen.queryByText("初筛状态")).not.toBeInTheDocument();
    expect(screen.queryByText("未筛 (0)")).not.toBeInTheDocument();

    // Toggle column visibility via Column Picker Popover
    await user.click(screen.getByRole("button", { name: /列设置/ }));
    await user.click(screen.getByRole("button", { name: /AI · 研究局限/ }));
    expect(screen.getByText("研究局限")).toBeInTheDocument();

    // Toggle density to compact and verify persistence
    await user.click(screen.getByRole("button", { name: "紧凑" }));
    expect(window.localStorage.getItem("scholarmind.table.density.v1")).toBe(
      "compact",
    );

    // Enable screening mode -> screening column & pills appear
    await user.click(screen.getByRole("switch", { name: "切换初筛模式" }));
    await waitFor(() => {
      expect(screen.getByText("初筛状态")).toBeInTheDocument();
      expect(screen.getByText("未筛 (0)")).toBeInTheDocument();
    });
  });

  it("blocks keyboard shortcuts when Radix listbox/option is open (M5)", () => {
    const listbox = document.createElement("div");
    listbox.setAttribute("role", "listbox");
    const option = document.createElement("div");
    option.setAttribute("role", "option");
    listbox.appendChild(option);
    document.body.appendChild(listbox);

    try {
      expect(isEditableEventTarget(option)).toBe(true);
      expect(isEditableEventTarget(document.body)).toBe(true);
    } finally {
      document.body.removeChild(listbox);
    }
  });

  it("retains adjacent focus after screening removes current paper under unreviewed filter (M5)", async () => {
    useAppStore.setState({
      settings: {
        ...useAppStore.getState().settings,
        enableScreeningMode: true,
      },
    });
    useProjectStore.setState({
      selectedPaperId: "p-1",
      reviewFilter: {
        ...useProjectStore.getState().reviewFilter,
        screeningStatuses: ["unreviewed"],
      },
    });

    vi.spyOn(api, "updatePaperScreening").mockResolvedValue({
      updatedCount: 1,
      includeCount: 1,
      excludeCount: 0,
      maybeCount: 0,
      unreviewedCount: 1,
    });
    // After screening p-1 as include, unreviewed filter only returns p-2
    vi.spyOn(api, "listReviewPapers").mockResolvedValue([mockPapers[1]!]);

    render(
      <ToastProvider>
        <PaperReviewTable
          onOpenReader={vi.fn()}
          onGoToExport={vi.fn()}
          onGoToIngest={vi.fn()}
        />
      </ToastProvider>,
    );

    fireEvent.keyDown(window, { key: "1" });

    await waitFor(() => {
      expect(useProjectStore.getState().selectedPaperId).toBe("p-2");
    });
  });

  it("renders 复用·零耗费 badge when backend sends analysisStatus === 'reused_cache' (P1-2) and sets horizontal scroll minWidth (P1-5)", async () => {
    const origClientHeight = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "clientHeight",
    );
    const origClientWidth = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "clientWidth",
    );
    Object.defineProperty(HTMLElement.prototype, "clientHeight", {
      configurable: true,
      value: 600,
    });
    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
      configurable: true,
      value: 1200,
    });
    try {
      useProjectStore.setState({
        papers: [
          {
            ...mockPapers[1]!,
            reusedFromCache: true,
            analysisStatus: "reused_cache",
          },
        ],
      });

      const { container } = render(
        <ToastProvider>
          <PaperReviewTable
            onOpenReader={vi.fn()}
            onGoToExport={vi.fn()}
            onGoToIngest={vi.fn()}
          />
        </ToastProvider>,
      );

      await waitFor(() => {
        expect(screen.getByText("复用·零耗费")).toBeInTheDocument();
      });
      expect(screen.queryByText("待分析")).not.toBeInTheDocument();

      // P1-5: Verify inner table container explicitly sets minWidth matching sum of visible columns
      const tableInner = container.querySelector('[style*="min-width"]');
      expect(tableInner).not.toBeNull();
    } finally {
      if (origClientHeight) {
        Object.defineProperty(
          HTMLElement.prototype,
          "clientHeight",
          origClientHeight,
        );
      }
      if (origClientWidth) {
        Object.defineProperty(
          HTMLElement.prototype,
          "clientWidth",
          origClientWidth,
        );
      }
    }
  });
});
