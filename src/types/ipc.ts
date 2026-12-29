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
  theme: ThemePreference;
  language: AppLanguage;
  onboardingCompleted: boolean;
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
  theme?: ThemePreference;
  language?: AppLanguage;
  onboardingCompleted?: boolean;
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
  status: ProjectStatus | string;
  pauseReason: string | null;
  paperCount: number;
  analyzedCount: number;
  reusedCacheCount: number;
  includeCount: number;
  excludeCount: number;
  maybeCount: number;
  unreviewedCount: number;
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
}

export interface UpdateProjectInput {
  name?: string;
  description?: string;
  sourceMode?: ProjectSourceMode;
  templateId?: string;
  downloadLimit?: number;
  selectedMetrics?: string[];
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
