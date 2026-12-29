use std::collections::HashMap;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SecretBackendKind {
    OsKeychain,
    EncryptedVault,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum SecretBackendPreference {
    #[default]
    Auto,
    OsKeychain,
    EncryptedVault,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum VaultProtectionMode {
    #[default]
    MachineDerived,
    MasterPassphrase,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SecretBackendStatus {
    pub active_backend: SecretBackendKind,
    pub preferred_backend: SecretBackendPreference,
    pub os_keychain_available: bool,
    pub fallback_reason: Option<String>,
    pub vault_mode: VaultProtectionMode,
    pub vault_locked: bool,
    pub vault_file_exists: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ModelPricing {
    pub input_per_million: f64,
    pub output_per_million: f64,
    pub currency: String,
    pub is_free: bool,
}

impl ModelPricing {
    pub fn free_cny() -> Self {
        Self {
            input_per_million: 0.0,
            output_per_million: 0.0,
            currency: "CNY".to_string(),
            is_free: true,
        }
    }

    pub fn cny(input: f64, output: f64) -> Self {
        Self {
            input_per_million: input,
            output_per_million: output,
            currency: "CNY".to_string(),
            is_free: input == 0.0 && output == 0.0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderPresetInfo {
    pub id: String,
    pub name: String,
    pub default_base_url: String,
    pub requires_api_key: bool,
    pub supports_models_api: bool,
    pub docs_url: String,
    pub description: String,
    pub default_model_hint: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderRecord {
    pub id: String,
    pub preset: String,
    pub name: String,
    pub base_url: String,
    pub supports_models_api: bool,
    pub enabled_models: Vec<String>,
    pub manual_models: Vec<String>,
    pub model_pricing: HashMap<String, ModelPricing>,
    pub is_enabled: bool,
    pub sort_order: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderDto {
    pub id: String,
    pub preset: String,
    pub name: String,
    pub base_url: String,
    pub supports_models_api: bool,
    pub enabled_models: Vec<String>,
    pub manual_models: Vec<String>,
    pub model_pricing: HashMap<String, ModelPricing>,
    pub is_enabled: bool,
    pub sort_order: i64,
    pub has_api_key: bool,
    pub requires_api_key: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveProviderInput {
    pub id: Option<String>,
    pub preset: String,
    pub name: String,
    pub base_url: String,
    pub supports_models_api: bool,
    #[serde(default)]
    pub enabled_models: Vec<String>,
    #[serde(default)]
    pub manual_models: Vec<String>,
    pub model_pricing: Option<HashMap<String, ModelPricing>>,
    #[serde(default = "default_true")]
    pub is_enabled: bool,
    pub sort_order: Option<i64>,
    /// `None` keeps existing key; `Some("")` deletes key; `Some(non_empty)` updates key.
    pub api_key: Option<String>,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderModelInfo {
    pub id: String,
    pub display_name: String,
    pub is_free: bool,
    pub is_thinking: bool,
    pub pricing: Option<ModelPricing>,
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchModelsResult {
    pub provider_id: String,
    pub models: Vec<ProviderModelInfo>,
    pub total_fetched: usize,
    pub filtered_out: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PingResult {
    pub provider_id: String,
    pub model_id: String,
    pub ok: bool,
    pub latency_ms: u64,
    pub reply_preview: Option<String>,
    pub thinking_protected: bool,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ModelSlot {
    pub provider_id: String,
    pub model_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub query_generation_slot: Option<ModelSlot>,
    pub batch_analysis_slot: Option<ModelSlot>,
    pub pubmed_email: String,
    pub pubmed_tool: String,
    pub has_ncbi_api_key: bool,
    pub has_easyscholar_key: bool,
    pub default_concurrency: u32,
    pub default_timeout_secs: u32,
    pub default_download_limit: u32,
    pub disable_thinking_for_reasoning_models: bool,
    pub theme: String,
    pub language: String,
    pub onboarding_completed: bool,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            query_generation_slot: None,
            batch_analysis_slot: None,
            pubmed_email: String::new(),
            pubmed_tool: "ScholarMind".to_string(),
            has_ncbi_api_key: false,
            has_easyscholar_key: false,
            default_concurrency: 2,
            default_timeout_secs: 90,
            default_download_limit: 20,
            disable_thinking_for_reasoning_models: true,
            theme: "system".to_string(),
            language: "zh-CN".to_string(),
            onboarding_completed: false,
        }
    }
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UpdateAppSettingsInput {
    /// `Some(None)` clears the slot; `Some(Some(slot))` sets it; `None` leaves unchanged.
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub query_generation_slot: Option<Option<ModelSlot>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub batch_analysis_slot: Option<Option<ModelSlot>>,
    pub pubmed_email: Option<String>,
    pub pubmed_tool: Option<String>,
    /// `None` keeps existing key; `Some("")` clears key; `Some(val)` stores key.
    pub ncbi_api_key: Option<String>,
    /// `None` keeps existing key; `Some("")` clears key; `Some(val)` stores key.
    pub easyscholar_key: Option<String>,
    pub default_concurrency: Option<u32>,
    pub default_timeout_secs: Option<u32>,
    pub default_download_limit: Option<u32>,
    pub disable_thinking_for_reasoning_models: Option<bool>,
    pub theme: Option<String>,
    pub language: Option<String>,
    pub onboarding_completed: Option<bool>,
}

fn deserialize_double_option<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: serde::Deserializer<'de>,
{
    Deserialize::deserialize(deserializer).map(Some)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TemplateField {
    pub key: String,
    pub label: String,
    pub description: String,
    pub data_type: String,
    pub required: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateDto {
    pub id: String,
    pub slug: String,
    pub name: String,
    pub version: i64,
    pub is_builtin: bool,
    pub description: String,
    pub output_language: String,
    pub fields: Vec<TemplateField>,
    pub custom_instructions: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EasyScholarTestResult {
    pub ok: bool,
    pub latency_ms: u64,
    pub sample_journal: String,
    pub message: String,
    pub rank_summary: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseCounts {
    pub papers: i64,
    pub projects: i64,
    pub templates: i64,
    pub providers: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BootstrapState {
    pub app_version: String,
    pub settings: AppSettings,
    pub secret_backend: SecretBackendStatus,
    pub presets: Vec<ProviderPresetInfo>,
    pub providers: Vec<ProviderDto>,
    pub templates: Vec<TemplateDto>,
    pub counts: DatabaseCounts,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderDiagnosticSummary {
    pub id: String,
    pub preset: String,
    pub name: String,
    pub base_url: String,
    pub has_api_key: bool,
    pub enabled_model_count: usize,
    pub manual_model_count: usize,
    pub is_enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticsReport {
    pub generated_at: String,
    pub app_version: String,
    pub os: String,
    pub arch: String,
    pub app_data_dir: String,
    pub log_dir: String,
    pub db_schema_version: i64,
    pub counts: DatabaseCounts,
    pub secret_backend: SecretBackendStatus,
    pub providers: Vec<ProviderDiagnosticSummary>,
    pub settings: AppSettings,
}

// ── M2: Multi-Project, PubMed, Importers & Dedup Models ───────────────────

#[derive(Debug, Clone)]
pub struct PaperCandidate {
    pub pmid: Option<String>,
    pub doi: Option<String>,
    pub title: String,
    pub authors: Vec<String>,
    pub journal_full: Option<String>,
    pub journal_abbr: Option<String>,
    pub publication_year: Option<i64>,
    pub keywords: Vec<String>,
    pub abstract_text: Option<String>,
    pub extra_fields: serde_json::Map<String, serde_json::Value>,
    pub raw_record: Option<String>,
    pub source_type: String,
    pub source_file: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSummaryDto {
    pub id: String,
    pub name: String,
    pub description: String,
    pub source_mode: String,
    pub query_question: Option<String>,
    pub ai_generated_query: Option<String>,
    pub executed_query: Option<String>,
    pub pubmed_hit_count: Option<i64>,
    pub download_limit: i64,
    pub template_id: Option<String>,
    pub template_version: Option<i64>,
    pub template_name: Option<String>,
    pub selected_metrics: Vec<String>,
    pub status: String,
    pub pause_reason: Option<String>,
    pub paper_count: i64,
    pub analyzed_count: i64,
    pub reused_cache_count: i64,
    pub include_count: i64,
    pub exclude_count: i64,
    pub maybe_count: i64,
    pub unreviewed_count: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateProjectInput {
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub source_mode: Option<String>,
    pub template_id: Option<String>,
    pub download_limit: Option<i64>,
    #[serde(default)]
    pub selected_metrics: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProjectInput {
    pub name: Option<String>,
    pub description: Option<String>,
    pub source_mode: Option<String>,
    pub template_id: Option<String>,
    pub download_limit: Option<i64>,
    pub selected_metrics: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DataQualityAudit {
    pub total_papers: i64,
    pub reused_cache_count: i64,
    pub source_breakdown: HashMap<String, i64>,
    pub title_covered: i64,
    pub authors_covered: i64,
    pub journal_covered: i64,
    pub doi_covered: i64,
    pub abstract_covered: i64,
    pub title_missing: i64,
    pub authors_missing: i64,
    pub journal_missing: i64,
    pub doi_missing: i64,
    pub abstract_missing: i64,
    pub title_rate: f64,
    pub authors_rate: f64,
    pub journal_rate: f64,
    pub doi_rate: f64,
    pub abstract_rate: f64,
    pub overall_completeness: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectDetailDto {
    pub project: ProjectSummaryDto,
    pub quality: DataQualityAudit,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProjectPapersQuery {
    pub search: Option<String>,
    pub source_type: Option<String>,
    pub sort_by: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectPaperItemDto {
    pub paper_id: String,
    pub project_paper_id: String,
    pub title: String,
    pub authors: Vec<String>,
    pub journal_full: Option<String>,
    pub journal_abbr: Option<String>,
    pub publication_year: Option<i64>,
    pub doi: Option<String>,
    pub pmid: Option<String>,
    pub has_abstract: bool,
    pub source_type: String,
    pub source_file: Option<String>,
    pub screening_status: String,
    pub screening_note: Option<String>,
    pub reused_from_cache: bool,
    pub active_analysis_id: Option<String>,
    pub analysis_status: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalysisSummaryDto {
    pub id: String,
    pub template_id: String,
    pub template_version: i64,
    pub model_id: String,
    pub status: String,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectPaperDetailDto {
    pub paper_id: String,
    pub project_paper_id: String,
    pub title: String,
    pub authors: Vec<String>,
    pub journal_full: Option<String>,
    pub journal_abbr: Option<String>,
    pub publication_year: Option<i64>,
    pub doi: Option<String>,
    pub pmid: Option<String>,
    pub keywords: Vec<String>,
    pub abstract_text: Option<String>,
    pub extra_fields: serde_json::Value,
    pub source_type: String,
    pub source_file: Option<String>,
    pub screening_status: String,
    pub screening_note: Option<String>,
    pub reused_from_cache: bool,
    pub analysis_summary: Option<AnalysisSummaryDto>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GeneratedQueryResult {
    pub query: String,
    pub provider_id: String,
    pub model_id: String,
    pub thinking_protected: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PubMedSearchCountResult {
    pub hit_count: u64,
    pub web_env: String,
    pub query_key: String,
    pub query_translation: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PubMedDownloadRequest {
    pub query: String,
    pub question: Option<String>,
    pub ai_generated_query: Option<String>,
    pub limit: u32,
    pub web_env: Option<String>,
    pub query_key: Option<String>,
    pub hit_count: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PubMedDownloadProgressEvent {
    pub project_id: String,
    pub fetched: usize,
    pub target: usize,
    pub inserted_new: usize,
    pub deduplicated_merged: usize,
    pub reused_cache: usize,
    pub status: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PubMedDownloadSummary {
    pub project_id: String,
    pub fetched: usize,
    pub target: usize,
    pub inserted_new: usize,
    pub deduplicated_merged: usize,
    pub reused_cache: usize,
    pub cancelled: bool,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectedImportFile {
    pub path: String,
    pub file_name: String,
    pub size_bytes: u64,
    pub detected_source_type: String,
    pub supported: bool,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportFileItem {
    pub path: String,
    pub source_type: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileImportSummary {
    pub path: String,
    pub file_name: String,
    pub source_type: String,
    pub parsed_count: usize,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportBatchResult {
    pub project_id: String,
    pub total_parsed: usize,
    pub inserted_new: usize,
    pub deduplicated_merged: usize,
    pub reused_cache: usize,
    pub files: Vec<FileImportSummary>,
    pub warnings: Vec<String>,
}
