import { describe, expect, it } from "vitest";

import {
  buildExportColumnOptions,
  countActiveReviewFilters,
  DEFAULT_REVIEW_FILTER,
  isEditableEventTarget,
  normalizeReviewFilterForIpc,
  resolveExportScopeCount,
  sanitizeFileName,
} from "@/lib/reviewHelpers";
import type { MetricDefinition, TemplateDto } from "@/types/ipc";

describe("reviewHelpers (M4)", () => {
  it("counts and normalizes multi-dimensional review filters accurately", () => {
    expect(countActiveReviewFilters(DEFAULT_REVIEW_FILTER)).toBe(0);

    const active = {
      ...DEFAULT_REVIEW_FILTER,
      keyword: "  oncology  ",
      screeningStatuses: ["include" as const],
      yearMin: 2022,
      minImpactFactor: 10.5,
      metricFilters: [
        { key: "xdu", query: "A类" },
        { key: "ccf", query: "   " },
      ],
    };

    expect(countActiveReviewFilters(active)).toBe(5);
    const normalized = normalizeReviewFilterForIpc(active);
    expect(normalized.keyword).toBe("oncology");
    expect(normalized.metricFilters).toEqual([{ key: "xdu", query: "A类" }]);
    expect(normalized.minImpactFactor).toBe(10.5);
  });

  it("blocks keyboard shortcuts inside inputs, textareas, selects, contenteditable, and modal dialogs", () => {
    const input = document.createElement("input");
    const textarea = document.createElement("textarea");
    const select = document.createElement("select");
    const editableDiv = document.createElement("div");
    editableDiv.setAttribute("contenteditable", "true");

    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    const insideDialog = document.createElement("button");
    dialog.appendChild(insideDialog);

    const regularRow = document.createElement("div");

    expect(isEditableEventTarget(input)).toBe(true);
    expect(isEditableEventTarget(textarea)).toBe(true);
    expect(isEditableEventTarget(select)).toBe(true);
    expect(isEditableEventTarget(editableDiv)).toBe(true);
    expect(isEditableEventTarget(insideDialog)).toBe(true);
    expect(isEditableEventTarget(regularRow)).toBe(false);
    expect(isEditableEventTarget(null)).toBe(false);

    // P2-7: Even if event.target is document.body, an open [role="dialog"] in DOM blocks background shortcuts
    document.body.appendChild(dialog);
    expect(isEditableEventTarget(document.body)).toBe(true);
    document.body.removeChild(dialog);
    expect(isEditableEventTarget(document.body)).toBe(false);
  });

  it("builds export column options with selected metrics and bound template fields and resolves scope counts", () => {
    const catalog: MetricDefinition[] = [
      {
        key: "sciif",
        label: "影响因子 (IF)",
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
    const template: TemplateDto = {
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

    const cols = buildExportColumnOptions(["sciif", "xdu"], catalog, template);
    expect(cols.some((c) => c.key === "metric:sciif" && c.label === "影响因子 (IF)")).toBe(true);
    expect(cols.some((c) => c.key === "metric:xdu" && c.label === "西安电子科技大学")).toBe(true);
    expect(cols.some((c) => c.key === "meta:title_zh" && c.defaultChecked)).toBe(true);
    expect(cols.some((c) => c.key === "meta:abstract_zh" && c.defaultChecked)).toBe(true);
    expect(cols.some((c) => c.key === "ai:core_conclusion" && c.label === "核心结论")).toBe(true);

    // When selectedMetrics is empty, recommended metrics are still exposed and defaultChecked
    const emptySelectedCols = buildExportColumnOptions([], catalog, template);
    expect(
      emptySelectedCols.some((c) => c.key === "metric:sciif" && c.defaultChecked),
    ).toBe(true);
    expect(
      emptySelectedCols.some((c) => c.key === "metric:xdu" && !c.defaultChecked),
    ).toBe(true);

    expect(resolveExportScopeCount("all", 100, 42, 7)).toBe(100);
    expect(resolveExportScopeCount("filtered", 100, 42, 7)).toBe(42);
    expect(resolveExportScopeCount("selected", 100, 42, 7)).toBe(7);

    expect(sanitizeFileName("  肿瘤/免疫:2025*研究  ")).toBe("肿瘤-免疫-2025-研究");
  });
});
