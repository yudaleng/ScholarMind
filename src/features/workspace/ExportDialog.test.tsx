import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@/components/ui/toast";
import { ExportDialog } from "@/features/workspace/ExportDialog";
import { DEFAULT_REVIEW_FILTER } from "@/lib/reviewHelpers";
import { api } from "@/lib/tauri";
import type {
  JournalMetricsDto,
  MetricDefinition,
  ProjectSummaryDto,
  TemplateDto,
} from "@/types/ipc";

const sampleCatalog: MetricDefinition[] = [
  {
    key: "sciif",
    label: "SCI 影响因子 (IF)",
    category: "international",
    categoryLabel: "国际标准",
    recommended: true,
  },
  {
    key: "sci",
    label: "JCR 分区",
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
  {
    key: "sciUpTop",
    label: "中科院 Top 期刊",
    category: "china",
    categoryLabel: "中国标准",
    recommended: false,
  },
  {
    key: "ccf",
    label: "CCF 推荐等级",
    category: "international",
    categoryLabel: "国际标准",
    recommended: true,
  },
  {
    key: "pku",
    label: "北大核心",
    category: "domestic_core",
    categoryLabel: "国内核心",
    recommended: true,
  },
  {
    key: "esi",
    label: "ESI 学科",
    category: "international",
    categoryLabel: "国际标准",
    recommended: true,
  },
  {
    key: "xdu",
    label: "西安电子科技大学",
    category: "university",
    categoryLabel: "19 所高校认定",
    recommended: false,
  },
];

const emptyMetricsProject: ProjectSummaryDto = {
  id: "proj-empty-metrics",
  name: "未配置指标的旧项目",
  description: "",
  sourceMode: "pubmed_online",
  queryQuestion: null,
  aiGeneratedQuery: null,
  executedQuery: null,
  pubmedHitCount: 3,
  downloadLimit: 20,
  templateId: "tpl-1",
  templateVersion: 1,
  templateName: "通用精读",
  selectedMetrics: [],
  includeTranslation: true,
  status: "idle",
  pauseReason: null,
  paperCount: 3,
  analyzedCount: 2,
  reusedCacheCount: 0,
  includeCount: 1,
  excludeCount: 0,
  maybeCount: 0,
  unreviewedCount: 2,
  createdAt: 1,
  updatedAt: 2,
};

const sampleTemplate: TemplateDto = {
  id: "tpl-1",
  slug: "general",
  name: "通用精读",
  version: 1,
  isBuiltin: true,
  description: "",
  outputLanguage: "zh-CN",
  fields: [
    {
      key: "core_conclusion",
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

describe("ExportDialog", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("shows journal metrics, allows searching/selecting all metrics, checks title/abstract translations, and shows cache-hit hint even when selectedMetrics is empty", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "chooseExportSavePath").mockResolvedValue("/tmp/out.xlsx");
    const exportSpy = vi.spyOn(api, "exportProjectPapers").mockResolvedValue({
      outputPath: "/tmp/out.xlsx",
      exportedCount: 3,
      continuationRows: 0,
      format: "xlsx",
    });

    const partialCache: Record<string, JournalMetricsDto> = {
      "paper-1": {
        journalNorm: "nature medicine",
        journalRaw: "Nature Medicine",
        issn: null,
        eissn: null,
        publisher: null,
        subjectArea: null,
        metrics: { sciif: "58.7", sciUp: "1区" },
        fetchedAt: 1,
        expiresAt: 9999999999999,
        isExpired: false,
      },
    };

    render(
      <ToastProvider>
        <ExportDialog
          open={true}
          onOpenChange={() => {}}
          project={emptyMetricsProject}
          filter={DEFAULT_REVIEW_FILTER}
          filteredCount={3}
          selectedPaperIds={[]}
          metricCatalog={sampleCatalog}
          boundTemplate={sampleTemplate}
          journalMetrics={partialCache}
          hasEasyscholarKey={true}
        />
      </ToastProvider>,
    );

    // 1. Journal metrics section is NEVER hidden even when project.selectedMetrics is []
    expect(screen.getByText("期刊指标（分区/IF/CCF/高校）")).toBeInTheDocument();
    expect(screen.getByLabelText("SCI 影响因子 (IF)")).toBeChecked();
    expect(screen.getByLabelText("中科院升级版大类")).toBeChecked();
    expect(screen.getByLabelText("JCR 分区")).toBeChecked();

    // 2. Title & abstract translation columns are visible and default checked
    expect(screen.getByLabelText("标题翻译（中文）")).toBeChecked();
    expect(screen.getByLabelText("摘要翻译（中文）")).toBeChecked();

    // 3. Cache-hit hint banner is displayed when only 1/3 papers have cached metrics
    expect(screen.getByText(/1\/3/)).toBeInTheDocument();
    expect(screen.getByText(/已命中期刊指标缓存/)).toBeInTheDocument();

    // 4. Search & select university metric `xdu` (西安电子科技大学)
    const searchInput = screen.getByPlaceholderText(/搜索全部 41 项期刊指标/);
    await user.type(searchInput, "xdu");
    const xduCheckbox = screen.getByLabelText("西安电子科技大学");
    expect(xduCheckbox).not.toBeChecked();
    await user.click(xduCheckbox);
    expect(xduCheckbox).toBeChecked();

    // 5. Trigger export and verify columns payload includes metric:sciUp, metric:xdu, meta:title_zh, meta:abstract_zh
    await user.click(screen.getByRole("button", { name: /导出 3 篇文献/ }));
    await waitFor(() => {
      expect(exportSpy).toHaveBeenCalledTimes(1);
    });
    const req = exportSpy.mock.calls[0]?.[0];
    expect(req?.columns).toEqual(
      expect.arrayContaining([
        "metric:sciif",
        "metric:sciUp",
        "metric:xdu",
        "meta:title_zh",
        "meta:abstract_zh",
        "ai:core_conclusion",
      ]),
    );
  });
});
