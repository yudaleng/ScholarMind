import { describe, expect, it } from "vitest";

import {
  formatPauseReason,
  getMetricShortLabel,
  getRecommendedMetricKeys,
  groupMetricsByCategory,
} from "@/lib/metrics";
import type { MetricDefinition } from "@/types/ipc";

const sampleCatalog: MetricDefinition[] = [
  {
    key: "sciif",
    label: "SCI 影响因子 (IF)",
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
    key: "pku",
    label: "北大核心",
    category: "domestic_core",
    categoryLabel: "国内核心",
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

describe("metrics helpers", () => {
  it("groups metrics in canonical category order and supports search filtering", () => {
    const groups = groupMetricsByCategory(sampleCatalog);
    expect(groups.map((g) => g.category)).toEqual([
      "international",
      "china",
      "domestic_core",
      "university",
    ]);

    const xduFiltered = groupMetricsByCategory(sampleCatalog, "xdu");
    expect(xduFiltered).toHaveLength(1);
    expect(xduFiltered[0]?.items[0]?.label).toBe("西安电子科技大学");

    expect(getRecommendedMetricKeys(sampleCatalog)).toEqual([
      "sciif",
      "sciUp",
      "pku",
    ]);
    expect(getMetricShortLabel("xdu", sampleCatalog)).toBe("西电");
  });

  it("formats pause reasons into clear user messages", () => {
    expect(formatPauseReason("system_sleep")).toContain("休眠");
    expect(formatPauseReason("auth_or_quota_circuit_break")).toContain("熔断");
    expect(formatPauseReason("app_restarted")).toContain("重启");
  });
});
