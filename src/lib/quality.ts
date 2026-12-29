import type { DataQualityAudit } from "@/types/ipc";

export interface QualityMetricRow {
  key: "title" | "authors" | "journal" | "doi" | "abstract";
  label: string;
  covered: number;
  missing: number;
  rate: number;
}

export function buildQualityMetricRows(audit: DataQualityAudit): QualityMetricRow[] {
  return [
    {
      key: "title",
      label: "标题",
      covered: audit.titleCovered,
      missing: audit.titleMissing,
      rate: audit.titleRate,
    },
    {
      key: "authors",
      label: "作者",
      covered: audit.authorsCovered,
      missing: audit.authorsMissing,
      rate: audit.authorsRate,
    },
    {
      key: "journal",
      label: "期刊",
      covered: audit.journalCovered,
      missing: audit.journalMissing,
      rate: audit.journalRate,
    },
    {
      key: "doi",
      label: "DOI",
      covered: audit.doiCovered,
      missing: audit.doiMissing,
      rate: audit.doiRate,
    },
    {
      key: "abstract",
      label: "摘要",
      covered: audit.abstractCovered,
      missing: audit.abstractMissing,
      rate: audit.abstractRate,
    },
  ];
}

export function getQualityGrade(completeness: number): {
  label: string;
  variant: "success" | "default" | "warning" | "danger";
} {
  if (completeness >= 90) {
    return { label: "优秀", variant: "success" };
  }
  if (completeness >= 75) {
    return { label: "良好", variant: "default" };
  }
  if (completeness >= 50) {
    return { label: "一般", variant: "warning" };
  }
  return { label: "偏低", variant: "danger" };
}

export function formatSourceTypeLabel(sourceType: string): string {
  switch (sourceType) {
    case "pubmed_online":
      return "PubMed 在线";
    case "pubmed":
      return "PubMed 文件";
    case "wos":
      return "Web of Science";
    case "sciencedirect":
      return "ScienceDirect";
    case "ris":
      return "RIS";
    case "bibtex":
      return "BibTeX";
    case "mixed":
      return "多源混合";
    case "local_import":
      return "本地导入";
    default:
      return sourceType;
  }
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
