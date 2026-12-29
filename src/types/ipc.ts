export type SecretBackendKind = "os_keychain" | "encrypted_vault";
export type SecretBackendPreference = "auto" | "os_keychain" | "encrypted_vault";
export type VaultProtectionMode = "machine_derived" | "master_passphrase";

export interface SecretBackendStatus {
  activeBackend: SecretBackendKind;
  preferredBackend: SecretBackendPreference;
  osKeychainAvailable: boolean;
  fallbackReason: string | null;
  vaultMode: VaultProtectionMode;
  vaultLocked: boolean;
  vaultFileExists: boolean;
}

export interface ModelPricing {
  inputPerMillion: number;
  outputPerMillion: number;
  currency: string;
  isFree: boolean;
}

export interface ProviderPresetInfo {
  id: string;
  name: string;
  defaultBaseUrl: string;
  requiresApiKey: boolean;
  supportsModelsApi: boolean;
  docsUrl: string;
  description: string;
  defaultModelHint: string;
}

export interface ProviderDto {
  id: string;
  preset: string;
  name: string;
  baseUrl: string;
  supportsModelsApi: boolean;
  enabledModels: string[];
  manualModels: string[];
  modelPricing: Record<string, ModelPricing>;
  isEnabled: boolean;
  sortOrder: number;
  hasApiKey: boolean;
  requiresApiKey: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface SaveProviderInput {
  id?: string;
  preset: string;
  name: string;
  baseUrl: string;
  supportsModelsApi: boolean;
  enabledModels: string[];
  manualModels: string[];
  modelPricing?: Record<string, ModelPricing>;
  isEnabled: boolean;
  sortOrder?: number;
  /** undefined = keep existing key; "" = delete key; non-empty = save key */
  apiKey?: string;
}

export interface ProviderModelInfo {
  id: string;
  displayName: string;
  isFree: boolean;
  isThinking: boolean;
  pricing: ModelPricing | null;
  source: "remote" | "manual" | string;
}

export interface FetchModelsResult {
  providerId: string;
  models: ProviderModelInfo[];
  totalFetched: number;
  filteredOut: number;
}

export interface PingResult {
  providerId: string;
  modelId: string;
  ok: boolean;
  latencyMs: number;
  replyPreview: string | null;
  thinkingProtected: boolean;
  message: string;
}

export interface ModelSlot {
  providerId: string;
  modelId: string;
}

export type ThemePreference = "system" | "light" | "dark";
export type AppLanguage = "zh-CN" | "en-US";

export interface AppSettings {
  queryGenerationSlot: ModelSlot | null;
  batchAnalysisSlot: ModelSlot | null;
  pubmedEmail: string;
  pubmedTool: string;
  hasNcbiApiKey: boolean;
  hasEasyscholarKey: boolean;
  defaultConcurrency: number;
  defaultTimeoutSecs: number;
  defaultDownloadLimit: number;
  disableThinkingForReasoningModels: boolean;
  includeTranslationInAnalysis: boolean;
  enableScreeningMode?: boolean;
  theme: ThemePreference;
  language: AppLanguage;
  onboardingCompleted: boolean;
  autoCheckUpdates: boolean;
  updateFeedUrl: string;
  lastUpdateCheckAt: number | null;
}

export interface UpdateAppSettingsInput {
  queryGenerationSlot?: ModelSlot | null;
  batchAnalysisSlot?: ModelSlot | null;
  pubmedEmail?: string;
  pubmedTool?: string;
  ncbiApiKey?: string;
  easyscholarKey?: string;
  defaultConcurrency?: number;
  defaultTimeoutSecs?: number;
  defaultDownloadLimit?: number;
  disableThinkingForReasoningModels?: boolean;
  includeTranslationInAnalysis?: boolean;
  enableScreeningMode?: boolean;
  theme?: ThemePreference;
  language?: AppLanguage;
  onboardingCompleted?: boolean;
  autoCheckUpdates?: boolean;
  updateFeedUrl?: string;
}

export interface TemplateField {
  key: string;
  label: string;
  description: string;
  dataType: string;
  required: boolean;
}

export interface TemplateDto {
  id: string;
  slug: string;
  name: string;
  version: number;
  isBuiltin: boolean;
  isDeleted?: boolean;
  description: string;
  outputLanguage: string;
  fields: TemplateField[];
  customInstructions: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface EasyScholarTestResult {
  ok: boolean;
  latencyMs: number;
  sampleJournal: string;
  message: string;
  rankSummary: string | null;
}

export interface DatabaseCounts {
  papers: number;
  projects: number;
  templates: number;
  providers: number;
}

export interface BootstrapState {
  appVersion: string;
  settings: AppSettings;
  secretBackend: SecretBackendStatus;
  presets: ProviderPresetInfo[];
  providers: ProviderDto[];
  templates: TemplateDto[];
  counts: DatabaseCounts;
}

export interface DiagnosticsReport {
  generatedAt: string;
  appVersion: string;
  os: string;
  arch: string;
  appDataDir: string;
  logDir: string;
  dbSchemaVersion: number;
  counts: DatabaseCounts;
  secretBackend: SecretBackendStatus;
  providers: Array<{
    id: string;
    preset: string;
    name: string;
    baseUrl: string;
    hasApiKey: boolean;
    enabledModelCount: number;
    manualModelCount: number;
    isEnabled: boolean;
  }>;
  settings: AppSettings;
}

export interface IpcErrorShape {
  code: string;
  message: string;
  details?: string | null;
  retryable?: boolean;
}

// ── M2: Multi-Project, PubMed & Importers Types ───────────────────────────

export type ProjectSourceMode = "pubmed_online" | "local_import" | "mixed";
export type ProjectStatus =
  | "idle"
  | "downloading"
  | "running"
  | "paused"
  | "completed"
  | "failed";

export interface ProjectSummaryDto {
  id: string;
  name: string;
  description: string;
  sourceMode: ProjectSourceMode | string;
  queryQuestion: string | null;
  aiGeneratedQuery: string | null;
  executedQuery: string | null;
  pubmedHitCount: number | null;
  downloadLimit: number;
  templateId: string | null;
  templateVersion: number | null;
  templateName: string | null;
  selectedMetrics: string[];
  includeTranslation?: boolean;
  status: ProjectStatus | string;
  pauseReason: string | null;
  paperCount: number;
  analyzedCount: number;
  translatedCount?: number;
  reusedCacheCount: number;
  includeCount: number;
  excludeCount: number;
  maybeCount: number;
  unreviewedCount: number;
  costByCurrency?: Record<string, number>;
  createdAt: number;
  updatedAt: number;
}

export interface CreateProjectInput {
  name: string;
  description?: string;
  sourceMode?: ProjectSourceMode;
  templateId?: string;
  downloadLimit?: number;
  selectedMetrics?: string[];
  includeTranslation?: boolean;
}

export interface UpdateProjectInput {
  name?: string;
  description?: string;
  sourceMode?: ProjectSourceMode;
  templateId?: string;
  downloadLimit?: number;
  selectedMetrics?: string[];
  includeTranslation?: boolean;
}

export interface DataQualityAudit {
  totalPapers: number;
  reusedCacheCount: number;
  sourceBreakdown: Record<string, number>;
  titleCovered: number;
  authorsCovered: number;
  journalCovered: number;
  doiCovered: number;
  abstractCovered: number;
  titleMissing: number;
  authorsMissing: number;
  journalMissing: number;
  doiMissing: number;
  abstractMissing: number;
  titleRate: number;
  authorsRate: number;
  journalRate: number;
  doiRate: number;
  abstractRate: number;
  overallCompleteness: number;
}

export interface ProjectDetailDto {
  project: ProjectSummaryDto;
  quality: DataQualityAudit;
  boundTemplate?: TemplateDto | null;
  costByCurrency?: Record<string, number>;
}

export type PaperSortBy = "imported_desc" | "year_desc" | "year_asc" | "title_asc";

export interface ProjectPapersQuery {
  search?: string;
  sourceType?: string;
  sortBy?: PaperSortBy;
}

export interface ProjectPaperItemDto {
  paperId: string;
  projectPaperId: string;
  title: string;
  authors: string[];
  journalFull: string | null;
  journalAbbr: string | null;
  publicationYear: number | null;
  doi: string | null;
  pmid: string | null;
  hasAbstract: boolean;
  sourceType: string;
  sourceFile: string | null;
  screeningStatus: string;
  screeningNote: string | null;
  reusedFromCache: boolean;
  activeAnalysisId: string | null;
  analysisStatus: string | null;
  createdAt: number;
}

export interface AnalysisSummaryDto {
  id: string;
  templateId: string;
  templateVersion: number;
  modelId: string;
  status: string;
  updatedAt: number;
}

export interface ProjectPaperDetailDto {
  paperId: string;
  projectPaperId: string;
  title: string;
  authors: string[];
  journalFull: string | null;
  journalAbbr: string | null;
  publicationYear: number | null;
  doi: string | null;
  pmid: string | null;
  keywords: string[];
  abstractText: string | null;
  extraFields: Record<string, unknown>;
  sourceType: string;
  sourceFile: string | null;
  screeningStatus: string;
  screeningNote: string | null;
  reusedFromCache: boolean;
  analysisSummary: AnalysisSummaryDto | null;
  createdAt: number;
  updatedAt: number;
}

export interface GeneratedQueryResult {
  query: string;
  providerId: string;
  modelId: string;
  thinkingProtected: boolean;
}

export interface PubMedSearchCountResult {
  hitCount: number;
  webEnv: string;
  queryKey: string;
  queryTranslation: string;
}

export interface PubMedDownloadRequest {
  query: string;
  question?: string;
  aiGeneratedQuery?: string;
  limit: number;
  webEnv?: string;
  queryKey?: string;
  hitCount?: number;
}

export interface PubMedDownloadProgressEvent {
  projectId: string;
  fetched: number;
  target: number;
  insertedNew: number;
  deduplicatedMerged: number;
  reusedCache: number;
  status: "running" | "completed" | "cancelled" | "failed" | string;
  message: string;
}

export interface PubMedDownloadSummary {
  projectId: string;
  fetched: number;
  target: number;
  insertedNew: number;
  deduplicatedMerged: number;
  reusedCache: number;
  cancelled: boolean;
  message: string;
}

export type LocalImportSourceType =
  | "wos"
  | "pubmed"
  | "sciencedirect"
  | "ris"
  | "bibtex"
  | "auto";

export interface InspectedImportFile {
  path: string;
  fileName: string;
  sizeBytes: number;
  detectedSourceType: string;
  supported: boolean;
  note: string | null;
}

export interface ImportFileItem {
  path: string;
  sourceType: string;
}

export interface FileImportSummary {
  path: string;
  fileName: string;
  sourceType: string;
  parsedCount: number;
  warnings: string[];
}

export interface ImportBatchResult {
  projectId: string;
  totalParsed: number;
  insertedNew: number;
  deduplicatedMerged: number;
  reusedCache: number;
  files: FileImportSummary[];
  warnings: string[];
}

// ── M3: Templates, EasyScholar 41 Metrics & Batch Scheduler Types ─────────

export interface SaveTemplateInput {
  id?: string;
  slug?: string;
  name: string;
  description?: string;
  outputLanguage: string;
  fields: TemplateField[];
  customInstructions?: string | null;
}

export interface TemplatePromptPreview {
  systemPrompt: string;
  userPromptSample: string;
  schemaExampleJson: string;
}

export interface MetricDefinition {
  key: string;
  label: string;
  category: "international" | "china" | "domestic_core" | "university" | string;
  categoryLabel: string;
  recommended: boolean;
}

export interface JournalMetricsDto {
  journalNorm: string;
  journalRaw: string;
  issn: string | null;
  eissn: string | null;
  publisher: string | null;
  subjectArea: string | null;
  metrics: Record<string, string>;
  fetchedAt: number;
  expiresAt: number;
  isExpired: boolean;
}

export interface JournalMetricsRefreshResult {
  projectId: string;
  totalUniqueJournals: number;
  cacheHits: number;
  fetchedFromApi: number;
  failedOrMissing: number;
  skippedNoKey: boolean;
}

export interface BatchAnalysisOptions {
  concurrency?: number;
  timeoutSecs?: number;
  includeEasyscholar?: boolean;
  disableThinking?: boolean;
  includeTranslation?: boolean;
  rerunMissingTranslation?: boolean;
}

export interface BatchReadinessCheck {
  key: string;
  label: string;
  ok: boolean;
  detail: string;
}

export interface BatchPreparationSummary {
  projectId: string;
  totalPapers: number;
  alreadySucceeded: number;
  crossProjectCacheHits: number;
  unknownBilledSkipped: number;
  pendingToRun: number;
  uncachedUniqueJournals: number;
  estimatedPromptTokens: number;
  estimatedCompletionTokens: number;
  estimatedCost: number | null;
  costCurrency: string | null;
  modelProviderName: string | null;
  modelId: string | null;
  templateId: string | null;
  templateName: string | null;
  templateVersion: number | null;
  defaultConcurrency: number;
  defaultTimeoutSecs: number;
  hasEasyscholarKey: boolean;
  selectedMetricsCount: number;
  includeTranslation: boolean;
  missingTranslationCount: number;
  canStart: boolean;
  checks: BatchReadinessCheck[];
}

export interface BatchLogEntry {
  timestamp: number;
  level: "info" | "warn" | "error" | string;
  stage: string;
  message: string;
}

export interface FailureReasonCount {
  reason: string;
  count: number;
}

export interface BatchProgressSnapshot {
  projectId: string;
  status: string;
  pauseReason: string | null;
  activeStage: "idle" | "metrics" | "analysis" | string;
  metricsTotal: number;
  metricsDone: number;
  metricsSkipped: boolean;
  analysisTotal: number;
  analysisDone: number;
  runQueueTotal?: number;
  runQueueDone?: number;
  projectTotalPapers?: number;
  projectSucceededTotal?: number;
  succeededCount: number;
  cachedCount: number;
  failedCount: number;
  unknownBilledCount: number;
  currentPaperTitle: string | null;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  estimatedCostUsd: number;
  costCurrency?: string | null;
  costByCurrency?: Record<string, number>;
  topFailureReasons: FailureReasonCount[];
  logs: BatchLogEntry[];
}

export interface DashboardSummaryDto {
  totalUniquePapers: number;
  totalCachedJournals: number;
  totalCacheReusedAnalyses: number;
  activeBatches: BatchProgressSnapshot[];
  activeDownloads: PubMedDownloadProgressEvent[];
  recentProjects: ProjectSummaryDto[];
}

export interface AnalysisDetailDto {
  id: string;
  paperId: string;
  projectId: string | null;
  templateId: string;
  templateVersion: number;
  providerId: string | null;
  modelId: string;
  status: string;
  attempts: number;
  rawResponse: string | null;
  structuredJson: Record<string, unknown> | null;
  editedJson: Record<string, unknown> | null;
  titleZh?: string | null;
  abstractZh?: string | null;
  aiTitleZh?: string | null;
  aiAbstractZh?: string | null;
  editedTitleZh?: string | null;
  editedAbstractZh?: string | null;
  hasManualEdits?: boolean;
  promptTokens: number;
  completionTokens: number;
  estimatedCostUsd: number;
  costCurrency?: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  updatedAt: number;
}

// ── M4: Screening, CoW Edits, Multi-Dim Review, Export & Backup Types ─────

export type ScreeningStatus = "unreviewed" | "include" | "exclude" | "maybe";

export interface UpdateScreeningInput {
  projectId: string;
  paperIds: string[];
  screeningStatus: ScreeningStatus;
  screeningNote?: string;
}

export interface ScreeningUpdateResult {
  updatedCount: number;
  includeCount: number;
  excludeCount: number;
  maybeCount: number;
  unreviewedCount: number;
}

export interface MetricFilterCriterion {
  key: string;
  query: string;
}

export type ReviewSortBy =
  | "imported_at"
  | "year"
  | "title"
  | "impact_factor"
  | "screening_status"
  | "analysis_status";

export type SortDirection = "asc" | "desc";

export interface ProjectPaperFilter {
  keyword?: string;
  sourceTypes?: string[];
  screeningStatuses?: ScreeningStatus[];
  analysisStatuses?: string[];
  yearMin?: number | null;
  yearMax?: number | null;
  minImpactFactor?: number | null;
  metricFilters?: MetricFilterCriterion[];
  sortBy?: ReviewSortBy;
  sortDir?: SortDirection;
}

export interface ReviewPaperRowDto {
  paperId: string;
  projectPaperId: string;
  title: string;
  authors: string[];
  journalFull: string | null;
  journalAbbr: string | null;
  publicationYear: number | null;
  doi: string | null;
  pmid: string | null;
  hasAbstract: boolean;
  sourceType: string;
  sourceFile: string | null;
  screeningStatus: ScreeningStatus | string;
  screeningNote: string | null;
  reusedFromCache: boolean;
  activeAnalysisId: string | null;
  analysisStatus: string;
  isEdited: boolean;
  impactFactor: number | null;
  selectedMetricsValues: Record<string, string>;
  effectiveFields: Record<string, string>;
  titleZh?: string | null;
  abstractZh?: string | null;
  aiTitleZh?: string | null;
  aiAbstractZh?: string | null;
  editedTitleZh?: string | null;
  editedAbstractZh?: string | null;
  createdAt: number;
}

export type ExportFormat = "xlsx" | "csv" | "ris" | "bibtex";
export type ExportScope = "all" | "filtered" | "selected";

export interface ExportProjectPapersRequest {
  projectId: string;
  format: ExportFormat;
  scope: ExportScope;
  filter?: ProjectPaperFilter;
  selectedPaperIds?: string[];
  columns?: string[];
  outputPath: string;
}

export interface ExportResultDto {
  outputPath: string;
  exportedCount: number;
  continuationRows: number;
  format: ExportFormat | string;
}

export interface BackupEntityCounts {
  papers: number;
  projects: number;
  projectPapers: number;
  templates: number;
  analysisResults: number;
  journalMetricsCache: number;
  providers: number;
  appSettings: number;
}

export interface BackupArchivePreview {
  archivePath: string;
  formatVersion: number;
  appVersion: string;
  exportedAt: string;
  bundleType: "full_library" | "single_project" | string;
  containsSecrets: boolean;
  projectName: string | null;
  checksumVerified: boolean;
  counts: BackupEntityCounts;
}

export interface BackupExportResult {
  outputPath: string;
  bundleType: string;
  containsSecrets: boolean;
  counts: BackupEntityCounts;
}

export interface BackupImportResult {
  bundleType: string;
  importedPapers: number;
  mergedPapers: number;
  importedProjects: number;
  importedTemplates: number;
  importedAnalysisResults: number;
  importedProjectPapers: number;
  importedJournalMetrics: number;
}

// ── M5: In-App Update Check & Runtime Info Types ──────────────────────────

export interface AppRuntimeInfo {
  appVersion: string;
  os: string;
  arch: string;
  appDataDir: string;
  logDir: string;
  autoCheckUpdates: boolean;
  updateFeedUrl: string;
  defaultUpdateFeedUrl?: string;
  officialReleasesPageUrl?: string;
  lastUpdateCheckAt: number | null;
}

export type UpdateCheckStatus =
  | "unconfigured"
  | "up_to_date"
  | "update_available"
  | "no_release"
  | "throttled"
  | "error";

export interface UpdateCheckResult {
  status: UpdateCheckStatus | string;
  currentVersion: string;
  latestVersion: string | null;
  releaseName: string | null;
  releaseNotes: string | null;
  publishedAt: string | null;
  downloadUrl: string | null;
  releasePageUrl: string | null;
  matchedAssetName: string | null;
  checkedAt: number | null;
  message: string;
}
