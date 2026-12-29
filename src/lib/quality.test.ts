import { describe, expect, it } from "vitest";

import {
  buildQualityMetricRows,
  formatFileSize,
  formatSourceTypeLabel,
  getQualityGrade,
} from "@/lib/quality";
import type { DataQualityAudit } from "@/types/ipc";

describe("quality audit helpers", () => {
  it("maps 5 coverage dimensions and computes grades accurately", () => {
    const audit: DataQualityAudit = {
      totalPapers: 10,
      reusedCacheCount: 3,
      sourceBreakdown: { wos: 6, pubmed_online: 4 },
      titleCovered: 10,
      authorsCovered: 9,
      journalCovered: 10,
      doiCovered: 8,
      abstractCovered: 7,
      titleMissing: 0,
      authorsMissing: 1,
      journalMissing: 0,
      doiMissing: 2,
      abstractMissing: 3,
      titleRate: 100,
      authorsRate: 90,
      journalRate: 100,
      doiRate: 80,
      abstractRate: 70,
      overallCompleteness: 88,
    };

    const rows = buildQualityMetricRows(audit);
    expect(rows).toHaveLength(5);
    expect(rows[0]).toEqual({
      key: "title",
      label: "标题",
      covered: 10,
      missing: 0,
      rate: 100,
    });
    expect(rows[4]?.missing).toBe(3);

    expect(getQualityGrade(94).label).toBe("优秀");
    expect(getQualityGrade(88).label).toBe("良好");
    expect(getQualityGrade(62).label).toBe("一般");
    expect(getQualityGrade(30).label).toBe("偏低");
  });

  it("formats source labels and byte sizes cleanly", () => {
    expect(formatSourceTypeLabel("pubmed_online")).toBe("PubMed 在线");
    expect(formatSourceTypeLabel("wos")).toBe("Web of Science");
    expect(formatSourceTypeLabel("sciencedirect")).toBe("ScienceDirect");
    expect(formatSourceTypeLabel("bibtex")).toBe("BibTeX");
    expect(formatFileSize(512)).toBe("512 B");
    expect(formatFileSize(2048)).toBe("2.0 KB");
    expect(formatFileSize(2 * 1024 * 1024)).toBe("2.00 MB");
  });
});
