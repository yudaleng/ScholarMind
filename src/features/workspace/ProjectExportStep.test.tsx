import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@/components/ui/toast";
import { ProjectExportStep } from "@/features/workspace/ProjectExportStep";
import { api } from "@/lib/tauri";
import { useAppStore } from "@/stores/useAppStore";
import { useProjectStore } from "@/stores/useProjectStore";
import type { MetricDefinition, ProjectDetailDto } from "@/types/ipc";

const catalog41: MetricDefinition[] = Array.from({ length: 41 }, (_, i) => ({
  key: i === 0 ? "sciif" : i === 40 ? "xdu" : `metric_${i}`,
  label:
    i === 0
      ? "SCI 影响因子 (IF)"
      : i === 40
        ? "西安电子科技大学"
        : `学术指标 ${i}`,
  category: i === 40 ? "university" : "international",
  categoryLabel: i === 40 ? "高校认定" : "国际标准",
  recommended: i < 6,
}));

const mockDetail: ProjectDetailDto = {
  project: {
    id: "proj-exp",
    name: "导出测试项目",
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
    selectedMetrics: ["sciif"],
    includeTranslation: true,
    status: "idle",
    pauseReason: null,
    paperCount: 3,
    analyzedCount: 2,
    translatedCount: 2,
    reusedCacheCount: 0,
    includeCount: 0,
    excludeCount: 0,
    maybeCount: 0,
    unreviewedCount: 3,
    createdAt: 1,
    updatedAt: 2,
  },
  quality: {
    totalPapers: 3,
    reusedCacheCount: 0,
    sourceBreakdown: { pubmed: 3 },
    titleCovered: 3,
    authorsCovered: 3,
    journalCovered: 3,
    doiCovered: 3,
    abstractCovered: 3,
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
  boundTemplate: null,
};

describe("ProjectExportStep", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    useAppStore.setState({
      metricCatalog: catalog41,
      settings: {
        ...useAppStore.getState().settings,
        hasEasyscholarKey: true,
      },
    });
    useProjectStore.setState({
      activeProjectId: "proj-exp",
      projectDetail: mockDetail,
      papers: [],
      selectedPaperIds: [],
      journalMetrics: {},
    });
  });

  it("expands all 41 EasyScholar metrics, remembers format/columns in localStorage, and syncs papers on metrics refresh (M3)", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "refreshProjectJournalMetrics").mockResolvedValue({
      projectId: "proj-exp",
      totalUniqueJournals: 2,
      cacheHits: 0,
      fetchedFromApi: 2,
      failedOrMissing: 0,
      skippedNoKey: false,
    });
    vi.spyOn(api, "getProjectJournalMetrics").mockResolvedValue({});
    const listPapersSpy = vi
      .spyOn(api, "listReviewPapers")
      .mockResolvedValue([]);

    const { unmount } = render(
      <ToastProvider>
        <ProjectExportStep />
      </ToastProvider>,
    );

    // Shows full 41 metrics count & expands to reveal xdu
    expect(
      screen.getByText("EasyScholar 期刊指标（全部 41 项）"),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /展开全部 41 项/ }));
    const xduCheckbox = screen.getByLabelText("西安电子科技大学");
    await user.click(xduCheckbox);

    // Switch format to CSV -> persisted in localStorage
    await user.click(screen.getByRole("button", { name: /CSV/ }));

    // Click quick fetch metrics -> triggers both journal metrics refresh AND listReviewPapers sync (M3)
    await user.click(screen.getByRole("button", { name: /立即拉取期刊指标/ }));
    await waitFor(() => {
      expect(api.refreshProjectJournalMetrics).toHaveBeenCalledWith(
        "proj-exp",
        false,
      );
      expect(listPapersSpy).toHaveBeenCalled();
    });

    unmount();

    // Re-mount and confirm format & xdu column persisted!
    render(
      <ToastProvider>
        <ProjectExportStep />
      </ToastProvider>,
    );
    expect(
      screen.getByRole("button", { name: /导出 CSV 文件/ }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /展开全部 41 项/ }));
    expect(screen.getByLabelText("西安电子科技大学")).toBeChecked();
  });
});
