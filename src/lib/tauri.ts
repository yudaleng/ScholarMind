import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open, save } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";

import type {
  AnalysisDetailDto,
  AppRuntimeInfo,
  AppSettings,
  BackupArchivePreview,
  BackupExportResult,
  BackupImportResult,
  BatchAnalysisOptions,
  BatchLogEntry,
  BatchPreparationSummary,
  BatchProgressSnapshot,
  BootstrapState,
  CreateProjectInput,
  DashboardSummaryDto,
  DiagnosticsReport,
  EasyScholarTestResult,
  ExportFormat,
  ExportProjectPapersRequest,
  ExportResultDto,
  FetchModelsResult,
  GeneratedQueryResult,
  ImportBatchResult,
  ImportFileItem,
  InspectedImportFile,
  JournalMetricsDto,
  JournalMetricsRefreshResult,
  MetricDefinition,
  PingResult,
  ProjectDetailDto,
  ProjectPaperDetailDto,
  ProjectPaperFilter,
  ProjectPaperItemDto,
  ProjectPapersQuery,
  ProjectSummaryDto,
  ProviderDto,
  PubMedDownloadProgressEvent,
  PubMedDownloadRequest,
  PubMedDownloadSummary,
  PubMedSearchCountResult,
  ReviewPaperRowDto,
  SaveProviderInput,
  SaveTemplateInput,
  ScreeningUpdateResult,
  SecretBackendPreference,
  SecretBackendStatus,
  TemplateDto,
  TemplatePromptPreview,
  UpdateAppSettingsInput,
  UpdateCheckResult,
  UpdateProjectInput,
  UpdateScreeningInput,
  VaultProtectionMode,
} from "@/types/ipc";

export function isTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    ("__TAURI_INTERNALS__" in window || "__TAURI__" in window)
  );
}

export const api = {
  getBootstrapState: () => invoke<BootstrapState>("get_bootstrap_state"),

  listProviders: () => invoke<ProviderDto[]>("list_providers"),

  saveProvider: (input: SaveProviderInput) =>
    invoke<ProviderDto>("save_provider", { input }),

  deleteProvider: (providerId: string) =>
    invoke<void>("delete_provider", { providerId }),

  fetchProviderModels: (providerId: string) =>
    invoke<FetchModelsResult>("fetch_provider_models", { providerId }),

  pingProviderModel: (providerId: string, modelId: string) =>
    invoke<PingResult>("ping_provider_model", { providerId, modelId }),

  getAppSettings: () => invoke<AppSettings>("get_app_settings"),

  updateAppSettings: (input: UpdateAppSettingsInput) =>
    invoke<AppSettings>("update_app_settings", { input }),

  testEasyScholarKey: (apiKey?: string) =>
    invoke<EasyScholarTestResult>("test_easyscholar_key", {
      apiKey: apiKey && apiKey.trim().length > 0 ? apiKey.trim() : null,
    }),

  listTemplates: (includeAllVersions = false) =>
    invoke<TemplateDto[]>("list_templates", { includeAllVersions }),

  // ── M3: Templates Center ────────────────────────────────────────────────
  saveTemplate: (input: SaveTemplateInput) =>
    invoke<TemplateDto>("save_template", { input }),

  duplicateTemplate: (templateId: string, newName?: string) =>
    invoke<TemplateDto>("duplicate_template", {
      templateId,
      newName: newName ?? null,
    }),

  deleteTemplate: (templateId: string) =>
    invoke<void>("delete_template", { templateId }),

  previewTemplatePrompt: (
    input: SaveTemplateInput,
    sampleAbstract?: string,
    includeTranslation?: boolean,
  ) =>
    invoke<TemplatePromptPreview>("preview_template_prompt", {
      input,
      sampleAbstract: sampleAbstract ?? null,
      includeTranslation: includeTranslation ?? null,
    }),

  exportTemplateJson: (templateId: string) =>
    invoke<string>("export_template_json", { templateId }),

  importTemplateJson: (jsonText: string) =>
    invoke<TemplateDto>("import_template_json", { jsonText }),

  // ── M3: EasyScholar 41 Metrics ──────────────────────────────────────────
  listEasyScholarMetricCatalog: () =>
    invoke<MetricDefinition[]>("list_easyscholar_metric_catalog"),

  getProjectJournalMetrics: (projectId: string) =>
    invoke<Record<string, JournalMetricsDto>>("get_project_journal_metrics", {
      projectId,
    }),

  refreshProjectJournalMetrics: (projectId: string, forceRefresh = false) =>
    invoke<JournalMetricsRefreshResult>("refresh_project_journal_metrics", {
      projectId,
      forceRefresh,
    }),

  // ── M3: Two-Stage Batch Analysis Scheduler ──────────────────────────────
  prepareBatchAnalysis: (projectId: string, options?: BatchAnalysisOptions) =>
    invoke<BatchPreparationSummary>("prepare_batch_analysis", {
      projectId,
      options: options ?? null,
    }),

  startBatchAnalysis: (projectId: string, options?: BatchAnalysisOptions) =>
    invoke<BatchProgressSnapshot>("start_batch_analysis", {
      projectId,
      options: options ?? null,
    }),

  pauseBatchAnalysis: (projectId: string) =>
    invoke<boolean>("pause_batch_analysis", { projectId }),

  resumeBatchAnalysis: (projectId: string, options?: BatchAnalysisOptions) =>
    invoke<BatchProgressSnapshot>("resume_batch_analysis", {
      projectId,
      options: options ?? null,
    }),

  rerunSinglePaper: (projectId: string, paperId: string) =>
    invoke<BatchProgressSnapshot>("rerun_single_paper", {
      projectId,
      paperId,
    }),

  retryFailedPapers: (projectId: string, includeUnknownBilled = false) =>
    invoke<BatchProgressSnapshot>("retry_failed_papers", {
      projectId,
      includeUnknownBilled,
    }),

  getBatchRuntimeStatus: (projectId: string) =>
    invoke<BatchProgressSnapshot>("get_batch_runtime_status", { projectId }),

  getPaperAnalysisDetail: (projectId: string, paperId: string) =>
    invoke<AnalysisDetailDto | null>("get_paper_analysis_detail", {
      projectId,
      paperId,
    }),

  pauseAllAndExit: () => invoke<void>("pause_all_and_exit"),

  onBatchProgress: async (
    handler: (payload: BatchProgressSnapshot) => void,
  ): Promise<UnlistenFn> => {
    if (!isTauriRuntime()) return () => {};
    return listen<BatchProgressSnapshot>("batch://progress", (e) =>
      handler(e.payload),
    );
  },

  onBatchState: async (
    handler: (payload: BatchProgressSnapshot) => void,
  ): Promise<UnlistenFn> => {
    if (!isTauriRuntime()) return () => {};
    return listen<BatchProgressSnapshot>("batch://state", (e) =>
      handler(e.payload),
    );
  },

  onBatchLog: async (
    handler: (payload: { projectId: string; entry: BatchLogEntry }) => void,
  ): Promise<UnlistenFn> => {
    if (!isTauriRuntime()) return () => {};
    return listen<{ projectId: string; entry: BatchLogEntry }>(
      "batch://log",
      (e) => handler(e.payload),
    );
  },

  onCloseRequestedWhileRunning: async (
    handler: () => void,
  ): Promise<UnlistenFn> => {
    if (!isTauriRuntime()) return () => {};
    return listen("app://close-requested-while-running", () => handler());
  },

  getSecretBackendStatus: () =>
    invoke<SecretBackendStatus>("get_secret_backend_status"),

  setSecretBackendPreference: (preference: SecretBackendPreference) =>
    invoke<SecretBackendStatus>("set_secret_backend_preference", { preference }),

  setVaultProtectionMode: (mode: VaultProtectionMode, passphrase?: string) =>
    invoke<SecretBackendStatus>("set_vault_protection_mode", {
      mode,
      passphrase: passphrase ?? null,
    }),

  unlockSecretVault: (passphrase: string) =>
    invoke<SecretBackendStatus>("unlock_secret_vault", { passphrase }),

  resetSecretVault: () => invoke<SecretBackendStatus>("reset_secret_vault"),

  openLogDir: () => invoke<string>("open_log_dir"),

  exportDiagnostics: (savePath?: string) =>
    invoke<DiagnosticsReport>("export_diagnostics", {
      savePath: savePath ?? null,
    }),

  getDashboardSummary: () =>
    invoke<DashboardSummaryDto>("get_dashboard_summary"),

  // ── M2: Multi-Project Management ────────────────────────────────────────
  listProjects: () => invoke<ProjectSummaryDto[]>("list_projects"),

  createProject: (input: CreateProjectInput) =>
    invoke<ProjectSummaryDto>("create_project", { input }),

  updateProject: (projectId: string, input: UpdateProjectInput) =>
    invoke<ProjectSummaryDto>("update_project", { projectId, input }),

  cloneProjectConfig: (projectId: string, newName?: string) =>
    invoke<ProjectSummaryDto>("clone_project_config", {
      projectId,
      newName: newName ?? null,
    }),

  deleteProject: (projectId: string) =>
    invoke<void>("delete_project", { projectId }),

  getProjectDetail: (projectId: string) =>
    invoke<ProjectDetailDto>("get_project_detail", { projectId }),

  listProjectPapers: (projectId: string, query?: ProjectPapersQuery) =>
    invoke<ProjectPaperItemDto[]>("list_project_papers", {
      projectId,
      query: query ?? null,
    }),

  getProjectPaperDetail: (projectId: string, paperId: string) =>
    invoke<ProjectPaperDetailDto>("get_project_paper_detail", {
      projectId,
      paperId,
    }),

  removeProjectPapers: (projectId: string, paperIds: string[]) =>
    invoke<number>("remove_project_papers", { projectId, paperIds }),

  // ── M2: PubMed Online Search & Cancelable Download ──────────────────────
  generatePubMedQuery: (question: string) =>
    invoke<GeneratedQueryResult>("generate_pubmed_query", { question }),

  searchPubMedCount: (query: string) =>
    invoke<PubMedSearchCountResult>("search_pubmed_count", { query }),

  downloadPubMedPapers: (projectId: string, request: PubMedDownloadRequest) =>
    invoke<PubMedDownloadSummary>("download_pubmed_papers", {
      projectId,
      request,
    }),

  cancelPubMedDownload: (projectId: string) =>
    invoke<boolean>("cancel_pubmed_download", { projectId }),

  listActiveDownloads: () =>
    invoke<PubMedDownloadProgressEvent[]>("list_active_downloads"),

  onPubMedDownloadProgress: async (
    handler: (payload: PubMedDownloadProgressEvent) => void,
  ): Promise<UnlistenFn> => {
    if (!isTauriRuntime()) {
      return () => {};
    }
    return listen<PubMedDownloadProgressEvent>(
      "pubmed://download-progress",
      (event) => handler(event.payload),
    );
  },

  // ── M2: Local Multi-Format Importers ────────────────────────────────────
  inspectImportFiles: (paths: string[]) =>
    invoke<InspectedImportFile[]>("inspect_import_files", { paths }),

  importLocalFiles: (projectId: string, files: ImportFileItem[]) =>
    invoke<ImportBatchResult>("import_local_files", { projectId, files }),

  chooseImportFiles: async (): Promise<string[]> => {
    if (!isTauriRuntime()) return [];
    const selected = await open({
      title: "选择文献导出文件（可多选）",
      multiple: true,
      filters: [
        {
          name: "文献数据文件",
          extensions: ["xls", "xlsx", "txt", "nbib", "ris", "bib"],
        },
      ],
    });
    if (!selected) return [];
    return Array.isArray(selected) ? selected : [selected];
  },

  onWindowFileDrop: async (
    handler: (paths: string[], eventType: "enter" | "over" | "drop" | "leave") => void,
  ): Promise<UnlistenFn> => {
    if (!isTauriRuntime()) {
      return () => {};
    }
    const webview = getCurrentWebview();
    return webview.onDragDropEvent((event) => {
      if (event.payload.type === "drop") {
        handler(event.payload.paths, "drop");
      } else if (event.payload.type === "enter") {
        handler(event.payload.paths, "enter");
      } else if (event.payload.type === "leave") {
        handler([], "leave");
      } else {
        handler([], "over");
      }
    });
  },

  chooseDiagnosticsSavePath: async (): Promise<string | null> => {
    if (!isTauriRuntime()) return null;
    const date = new Date().toISOString().slice(0, 10);
    const chosen = await save({
      title: "导出 ScholarMind 诊断报告",
      defaultPath: `scholarmind-diagnostics-${date}.json`,
      filters: [{ name: "JSON", extensions: ["json"] }],
    });
    return typeof chosen === "string" ? chosen : null;
  },

  // ── M4: Screening, CoW Edits, Multi-Dim Review, Export & Backup ─────────
  updatePaperScreening: (input: UpdateScreeningInput) =>
    invoke<ScreeningUpdateResult>("update_paper_screening", { input }),

  savePaperAnalysisEdits: (
    projectId: string,
    paperId: string,
    editedJson?: Record<string, unknown> | null,
    editedTitleZh?: string | null,
    editedAbstractZh?: string | null,
  ) =>
    invoke<AnalysisDetailDto>("save_paper_analysis_edits", {
      projectId,
      paperId,
      editedJson: editedJson ?? null,
      editedTitleZh: editedTitleZh === undefined ? null : editedTitleZh,
      editedAbstractZh: editedAbstractZh === undefined ? null : editedAbstractZh,
    }),

  resetPaperAnalysisEdits: (projectId: string, paperId: string) =>
    invoke<AnalysisDetailDto | null>("reset_paper_analysis_edits", {
      projectId,
      paperId,
    }),

  listReviewPapers: (projectId: string, filter?: ProjectPaperFilter) =>
    invoke<ReviewPaperRowDto[]>("list_review_papers", {
      projectId,
      filter: filter ?? null,
    }),

  exportProjectPapers: (request: ExportProjectPapersRequest) =>
    invoke<ExportResultDto>("export_project_papers", { request }),

  openLocalFile: (path: string) => invoke<void>("open_local_file", { path }),

  revealLocalFile: (path: string) =>
    invoke<void>("reveal_local_file", { path }),

  exportFullBackup: (outputPath: string) =>
    invoke<BackupExportResult>("export_full_backup", { outputPath }),

  exportProjectBundle: (projectId: string, outputPath: string) =>
    invoke<BackupExportResult>("export_project_bundle", {
      projectId,
      outputPath,
    }),

  inspectBackupArchive: (archivePath: string) =>
    invoke<BackupArchivePreview>("inspect_backup_archive", { archivePath }),

  importBackupArchive: (archivePath: string) =>
    invoke<BackupImportResult>("import_backup_archive", { archivePath }),

  // ── M5: In-App Update Check & Runtime Info ──────────────────────────────
  getAppRuntimeInfo: () => invoke<AppRuntimeInfo>("get_app_runtime_info"),

  checkAppUpdate: (force = false) =>
    invoke<UpdateCheckResult>("check_app_update", { force }),

  chooseExportSavePath: async (
    format: ExportFormat,
    defaultBaseName: string,
  ): Promise<string | null> => {
    if (!isTauriRuntime()) return null;
    const map: Record<
      ExportFormat,
      { ext: string; name: string; title: string }
    > = {
      xlsx: {
        ext: "xlsx",
        name: "Excel 工作簿",
        title: "导出文献为 Excel (.xlsx)",
      },
      csv: {
        ext: "csv",
        name: "CSV 表格 (UTF-8 BOM)",
        title: "导出文献为 CSV (.csv)",
      },
      ris: {
        ext: "ris",
        name: "RIS 引文文件",
        title: "导出文献为 RIS (.ris)",
      },
      bibtex: {
        ext: "bib",
        name: "BibTeX 引文文件",
        title: "导出文献为 BibTeX (.bib)",
      },
    };
    const meta = map[format];
    const chosen = await save({
      title: meta.title,
      defaultPath: `${defaultBaseName}.${meta.ext}`,
      filters: [{ name: meta.name, extensions: [meta.ext] }],
    });
    return typeof chosen === "string" ? chosen : null;
  },

  chooseBackupSavePath: async (
    defaultBaseName: string,
  ): Promise<string | null> => {
    if (!isTauriRuntime()) return null;
    const chosen = await save({
      title: "保存 ScholarMind 无密钥备份包",
      defaultPath: `${defaultBaseName}.scholarmind.zip`,
      filters: [{ name: "ScholarMind 备份包", extensions: ["zip"] }],
    });
    return typeof chosen === "string" ? chosen : null;
  },

  chooseBackupArchiveFile: async (): Promise<string | null> => {
    if (!isTauriRuntime()) return null;
    const chosen = await open({
      title: "选择 ScholarMind 备份或项目分享包 (.scholarmind.zip)",
      multiple: false,
      filters: [{ name: "ScholarMind 备份包", extensions: ["zip"] }],
    });
    if (!chosen) return null;
    return Array.isArray(chosen) ? (chosen[0] ?? null) : chosen;
  },

  openExternalUrl: async (url: string): Promise<void> => {
    if (!url) return;
    if (isTauriRuntime()) {
      await openUrl(url);
    } else {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  },
};
