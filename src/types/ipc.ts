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
