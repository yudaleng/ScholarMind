pub mod m2;
pub mod m3;
pub mod m4;
pub mod m5;

use std::collections::HashMap;
use std::fs;

use tauri::State;
use tauri_plugin_opener::OpenerExt;

use crate::db::migrations::current_version;
use crate::db::repo::{self, SettingsPatch, UpsertProviderParams};
use crate::error::{AppError, AppResult};
use crate::llm::client::{
    fetch_models, normalize_base_url, ping_model, test_easyscholar_key as run_easyscholar_test,
};
use crate::llm::presets::{builtin_presets, preset_requires_api_key, siliconflow_reference_pricing};
use crate::models::{
    AppSettings, BootstrapState, DashboardSummaryDto, DiagnosticsReport, EasyScholarTestResult,
    FetchModelsResult, PingResult, ProviderDiagnosticSummary, ProviderDto, ProviderRecord,
    SaveProviderInput, SecretBackendPreference, SecretBackendStatus, TemplateDto,
    UpdateAppSettingsInput, VaultProtectionMode,
};
use crate::secrets::{provider_secret_name, EASYSCHOLAR_SECRET_KEY, PUBMED_API_KEY_SECRET};
use crate::state::AppState;

async fn hydrate_provider_dto(
    record: ProviderRecord,
    state: &AppState,
) -> AppResult<ProviderDto> {
    let has_api_key = state
        .secrets
        .has_secret(provider_secret_name(&record.id))
        .await?;
    let requires_api_key = preset_requires_api_key(&record.preset, &record.base_url);
    Ok(ProviderDto {
        id: record.id,
        preset: record.preset,
        name: record.name,
        base_url: record.base_url,
        supports_models_api: record.supports_models_api,
        enabled_models: record.enabled_models,
        manual_models: record.manual_models,
        model_pricing: record.model_pricing,
        is_enabled: record.is_enabled,
        sort_order: record.sort_order,
        has_api_key,
        requires_api_key,
        created_at: record.created_at,
        updated_at: record.updated_at,
    })
}

async fn load_hydrated_providers(state: &AppState) -> AppResult<Vec<ProviderDto>> {
    let records = state.db.run(|conn| repo::list_providers(conn)).await?;
    let mut out = Vec::with_capacity(records.len());
    for record in records {
        out.push(hydrate_provider_dto(record, state).await?);
    }
    Ok(out)
}

async fn load_settings_with_secret_flags(state: &AppState) -> AppResult<AppSettings> {
    let has_ncbi = state
        .secrets
        .has_secret(PUBMED_API_KEY_SECRET.to_string())
        .await?;
    let has_easyscholar = state
        .secrets
        .has_secret(EASYSCHOLAR_SECRET_KEY.to_string())
        .await?;
    state
        .db
        .run(move |conn| repo::load_app_settings(conn, has_ncbi, has_easyscholar))
        .await
}

fn clean_model_list(models: Vec<String>) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for item in models {
        let trimmed = item.trim();
        if trimmed.is_empty() || trimmed.chars().count() > 140 {
            continue;
        }
        let key = trimmed.to_ascii_lowercase();
        if seen.insert(key) {
            out.push(trimmed.to_string());
        }
    }
    out
}

#[tauri::command]
pub async fn get_bootstrap_state(state: State<'_, AppState>) -> AppResult<BootstrapState> {
    let settings = load_settings_with_secret_flags(&state).await?;
    let secret_backend = state.secrets.status().await?;
    let providers = load_hydrated_providers(&state).await?;
    let (templates, counts) = state
        .db
        .run(|conn| {
            let templates = crate::templates::list_templates(conn, false)?;
            let counts = repo::get_database_counts(conn)?;
            Ok((templates, counts))
        })
        .await?;

    Ok(BootstrapState {
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        settings,
        secret_backend,
        presets: builtin_presets(),
        providers,
        templates,
        counts,
    })
}

#[tauri::command]
pub async fn list_providers(state: State<'_, AppState>) -> AppResult<Vec<ProviderDto>> {
    load_hydrated_providers(&state).await
}

#[tauri::command]
pub async fn save_provider(
    state: State<'_, AppState>,
    input: SaveProviderInput,
) -> AppResult<ProviderDto> {
    let name = input.name.trim().to_string();
    if name.is_empty() {
        return Err(AppError::Validation("接入商名称不能为空".into()));
    }
    let preset = input.preset.trim().to_ascii_lowercase();
    if preset.is_empty() {
        return Err(AppError::Validation("接入商预设类型不能为空".into()));
    }
    let normalized_base_url = normalize_base_url(&input.base_url)?;
    let enabled_models = clean_model_list(input.enabled_models);
    let manual_models = clean_model_list(input.manual_models);

    let model_pricing = match input.model_pricing {
        Some(pricing) => pricing,
        None if preset == "siliconflow" => siliconflow_reference_pricing(),
        None => HashMap::new(),
    };

    let record = state
        .db
        .run(move |conn| {
            repo::upsert_provider(
                conn,
                UpsertProviderParams {
                    id: input.id,
                    preset,
                    name,
                    base_url: normalized_base_url,
                    supports_models_api: input.supports_models_api,
                    enabled_models,
                    manual_models,
                    model_pricing,
                    is_enabled: input.is_enabled,
                    sort_order: input.sort_order,
                },
            )
        })
        .await?;

    if let Some(api_key) = input.api_key {
        let secret_key = provider_secret_name(&record.id);
        if api_key.trim().is_empty() {
            state.secrets.delete_secret(secret_key).await?;
        } else {
            state
                .secrets
                .set_secret(secret_key, api_key.trim().to_string())
                .await?;
        }
    }

    hydrate_provider_dto(record, &state).await
}

#[tauri::command]
pub async fn delete_provider(state: State<'_, AppState>, provider_id: String) -> AppResult<()> {
    let id = provider_id.trim().to_string();
    if id.is_empty() {
        return Err(AppError::Validation("缺少接入商 ID".into()));
    }
    let id_for_db = id.clone();
    state
        .db
        .run(move |conn| repo::soft_delete_provider(conn, &id_for_db))
        .await?;
    state.secrets.delete_secret(provider_secret_name(&id)).await?;
    Ok(())
}

#[tauri::command]
pub async fn fetch_provider_models(
    state: State<'_, AppState>,
    provider_id: String,
) -> AppResult<FetchModelsResult> {
    let id = provider_id.trim().to_string();
    let id_for_db = id.clone();
    let provider = state
        .db
        .run(move |conn| repo::get_provider(conn, &id_for_db))
        .await?
        .ok_or_else(|| AppError::NotFound("未找到指定的接入商配置".into()))?;
    repo::ensure_provider_enabled(&provider, "拉取可用模型列表")?;

    let api_key = state
        .secrets
        .get_secret(provider_secret_name(&provider.id))
        .await?;
    if preset_requires_api_key(&provider.preset, &provider.base_url)
        && api_key.as_deref().unwrap_or("").trim().is_empty()
    {
        return Err(AppError::Validation(
            "请先保存该接入商的 API Key，再拉取可用模型列表".into(),
        ));
    }

    fetch_models(
        &state.http_client,
        &provider.id,
        &provider.preset,
        &provider.base_url,
        api_key.as_deref(),
    )
    .await
}

#[tauri::command]
pub async fn ping_provider_model(
    state: State<'_, AppState>,
    provider_id: String,
    model_id: String,
) -> AppResult<PingResult> {
    let id = provider_id.trim().to_string();
    let id_for_db = id.clone();
    let provider = state
        .db
        .run(move |conn| repo::get_provider(conn, &id_for_db))
        .await?
        .ok_or_else(|| AppError::NotFound("未找到指定的接入商配置".into()))?;
    repo::ensure_provider_enabled(&provider, "执行模型连通测试")?;

    let api_key = state
        .secrets
        .get_secret(provider_secret_name(&provider.id))
        .await?;
    if preset_requires_api_key(&provider.preset, &provider.base_url)
        && api_key.as_deref().unwrap_or("").trim().is_empty()
    {
        return Err(AppError::Validation(
            "请先为该接入商保存 API Key，再执行模型连通测试".into(),
        ));
    }

    let settings = load_settings_with_secret_flags(&state).await?;
    ping_model(
        &state.http_client,
        &provider.id,
        &provider.preset,
        &provider.base_url,
        api_key.as_deref(),
        &model_id,
        settings.disable_thinking_for_reasoning_models,
    )
    .await
}

#[tauri::command]
pub async fn get_app_settings(state: State<'_, AppState>) -> AppResult<AppSettings> {
    load_settings_with_secret_flags(&state).await
}

#[tauri::command]
pub async fn update_app_settings(
    state: State<'_, AppState>,
    input: UpdateAppSettingsInput,
) -> AppResult<AppSettings> {
    if let Some(ncbi_key) = input.ncbi_api_key {
        if ncbi_key.trim().is_empty() {
            state
                .secrets
                .delete_secret(PUBMED_API_KEY_SECRET.to_string())
                .await?;
        } else {
            state
                .secrets
                .set_secret(PUBMED_API_KEY_SECRET.to_string(), ncbi_key.trim().to_string())
                .await?;
        }
    }

    if let Some(es_key) = input.easyscholar_key {
        if es_key.trim().is_empty() {
            state
                .secrets
                .delete_secret(EASYSCHOLAR_SECRET_KEY.to_string())
                .await?;
        } else {
            state
                .secrets
                .set_secret(EASYSCHOLAR_SECRET_KEY.to_string(), es_key.trim().to_string())
                .await?;
        }
    }

    let patch = SettingsPatch {
        query_generation_slot: input.query_generation_slot,
        batch_analysis_slot: input.batch_analysis_slot,
        pubmed_email: input.pubmed_email,
        pubmed_tool: input.pubmed_tool,
        default_concurrency: input.default_concurrency,
        default_timeout_secs: input.default_timeout_secs,
        default_download_limit: input.default_download_limit,
        disable_thinking_for_reasoning_models: input.disable_thinking_for_reasoning_models,
        include_translation_in_analysis: input.include_translation_in_analysis,
        enable_screening_mode: input.enable_screening_mode,
        theme: input.theme,
        language: input.language,
        onboarding_completed: input.onboarding_completed,
        auto_check_updates: input.auto_check_updates,
        update_feed_url: input.update_feed_url,
    };

    state
        .db
        .run(move |conn| repo::save_app_settings_patch(conn, patch))
        .await?;

    load_settings_with_secret_flags(&state).await
}

#[tauri::command]
pub async fn test_easyscholar_key(
    state: State<'_, AppState>,
    api_key: Option<String>,
) -> AppResult<EasyScholarTestResult> {
    let key = match api_key.filter(|k| !k.trim().is_empty()) {
        Some(inline) => inline,
        None => state
            .secrets
            .get_secret(EASYSCHOLAR_SECRET_KEY.to_string())
            .await?
            .ok_or_else(|| AppError::Validation("尚未配置 EasyScholar Secret Key".into()))?,
    };
    run_easyscholar_test(&state.http_client, &key).await
}

#[tauri::command]
pub async fn list_templates(
    state: State<'_, AppState>,
    include_all_versions: Option<bool>,
) -> AppResult<Vec<TemplateDto>> {
    let all_ver = include_all_versions.unwrap_or(false);
    state
        .db
        .run(move |conn| crate::templates::list_templates(conn, all_ver))
        .await
}

#[tauri::command]
pub async fn get_secret_backend_status(
    state: State<'_, AppState>,
) -> AppResult<SecretBackendStatus> {
    state.secrets.status().await
}

#[tauri::command]
pub async fn set_secret_backend_preference(
    state: State<'_, AppState>,
    preference: SecretBackendPreference,
) -> AppResult<SecretBackendStatus> {
    state
        .db
        .run(move |conn| repo::set_secret_backend_preference(conn, preference))
        .await?;
    state.secrets.set_preference(preference).await
}

#[tauri::command]
pub async fn set_vault_protection_mode(
    state: State<'_, AppState>,
    mode: VaultProtectionMode,
    passphrase: Option<String>,
) -> AppResult<SecretBackendStatus> {
    state.secrets.set_vault_mode(mode, passphrase).await
}

#[tauri::command]
pub async fn unlock_secret_vault(
    state: State<'_, AppState>,
    passphrase: String,
) -> AppResult<SecretBackendStatus> {
    state.secrets.unlock_vault(passphrase).await
}

#[tauri::command]
pub async fn reset_secret_vault(state: State<'_, AppState>) -> AppResult<SecretBackendStatus> {
    state.secrets.reset_vault().await
}

#[tauri::command]
pub async fn open_log_dir(app: tauri::AppHandle, state: State<'_, AppState>) -> AppResult<String> {
    let log_dir = state.log_dir.clone();
    let log_dir_for_fs = log_dir.clone();
    tokio::task::spawn_blocking(move || fs::create_dir_all(&log_dir_for_fs))
        .await
        .map_err(|err| AppError::Internal(format!("创建日志目录任务失败: {err}")))??;

    let path_str = log_dir.to_string_lossy().to_string();
    app.opener()
        .open_path(&path_str, None::<&str>)
        .map_err(|err| AppError::Io(format!("无法打开日志目录：{err}")))?;
    Ok(path_str)
}

#[tauri::command]
pub async fn export_diagnostics(
    state: State<'_, AppState>,
    save_path: Option<String>,
) -> AppResult<DiagnosticsReport> {
    let settings = load_settings_with_secret_flags(&state).await?;
    let secret_backend = state.secrets.status().await?;
    let providers = load_hydrated_providers(&state).await?;
    let (db_schema_version, counts) = state
        .db
        .run(|conn| {
            let ver = current_version(conn)?;
            let counts = repo::get_database_counts(conn)?;
            Ok((ver, counts))
        })
        .await?;

    let providers_summary = providers
        .into_iter()
        .map(|p| ProviderDiagnosticSummary {
            id: p.id,
            preset: p.preset,
            name: p.name,
            base_url: p.base_url,
            has_api_key: p.has_api_key,
            enabled_model_count: p.enabled_models.len(),
            manual_model_count: p.manual_models.len(),
            is_enabled: p.is_enabled,
        })
        .collect();

    let report = DiagnosticsReport {
        generated_at: chrono::Utc::now().to_rfc3339(),
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        app_data_dir: state.app_data_dir.to_string_lossy().to_string(),
        log_dir: state.log_dir.to_string_lossy().to_string(),
        db_schema_version,
        counts,
        secret_backend,
        providers: providers_summary,
        settings,
    };

    if let Some(target_path) = save_path.filter(|p| !p.trim().is_empty()) {
        let json = serde_json::to_string_pretty(&report)?;
        tokio::task::spawn_blocking(move || fs::write(target_path, json))
            .await
            .map_err(|err| AppError::Internal(format!("写入诊断文件任务异常: {err}")))??;
    }

    Ok(report)
}

/// Dashboard global aggregation helper (directly testable without Tauri `State`).
pub async fn build_dashboard_summary(state: &AppState) -> AppResult<DashboardSummaryDto> {
    let now = crate::db::now_ms();
    let (total_unique_papers, total_cached_journals, total_cache_reused_analyses, recent_projects) =
        state
            .db
            .run(move |conn| {
                let total_unique_papers: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM papers WHERE deleted_at IS NULL",
                    [],
                    |r| r.get(0),
                )?;
                let total_cached_journals: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM journal_metrics_cache WHERE expires_at > ?1",
                    rusqlite::params![now],
                    |r| r.get(0),
                )?;
                let total_cache_reused_analyses: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM project_papers WHERE reused_from_cache = 1 AND deleted_at IS NULL",
                    [],
                    |r| r.get(0),
                )?;
                let recent_projects = crate::projects::list_projects(conn)?;
                Ok((
                    total_unique_papers,
                    total_cached_journals,
                    total_cache_reused_analyses,
                    recent_projects,
                ))
            })
            .await?;

    let mut active_batch_ids: Vec<String> = Vec::new();
    let mut seen_ids = std::collections::HashSet::new();
    for pid in state.batch_runtime.active_project_ids() {
        if seen_ids.insert(pid.clone()) {
            active_batch_ids.push(pid);
        }
    }
    for proj in &recent_projects {
        if (proj.status == "running" || proj.status == "paused") && seen_ids.insert(proj.id.clone())
        {
            active_batch_ids.push(proj.id.clone());
        }
    }

    let mut active_batches = Vec::with_capacity(active_batch_ids.len());
    for pid in active_batch_ids {
        if let Ok(snap) =
            crate::batch::build_db_snapshot(&state.db, &state.batch_runtime, &pid).await
        {
            active_batches.push(snap);
        }
    }

    let active_downloads = state
        .active_downloads
        .lock()
        .map(|g| g.values().cloned().collect::<Vec<_>>())
        .unwrap_or_default();

    Ok(DashboardSummaryDto {
        total_unique_papers,
        total_cached_journals,
        total_cache_reused_analyses,
        active_batches,
        active_downloads,
        recent_projects,
    })
}

#[tauri::command]
pub async fn get_dashboard_summary(state: State<'_, AppState>) -> AppResult<DashboardSummaryDto> {
    build_dashboard_summary(state.inner()).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;
    use crate::llm::client::build_http_client;
    use crate::secrets::SecretManager;
    use tempfile::tempdir;

    #[tokio::test]
    async fn provider_dto_hydration_and_soft_delete_clears_slots() {
        let dir = tempdir().unwrap();
        let db = Database::open_in_memory().unwrap();
        let secrets = SecretManager::new_vault_only_for_test(dir.path().to_path_buf()).unwrap();
        let state = AppState {
            db,
            secrets,
            http_client: build_http_client().unwrap(),
            ncbi_limiter: crate::pubmed::NcbiRateLimiter::new(),
            easyscholar_limiter: crate::easyscholar::EasyScholarRateLimiter::new(),
            download_tokens: std::sync::Arc::new(std::sync::Mutex::new(std::collections::HashMap::new())),
            active_downloads: std::sync::Arc::new(std::sync::Mutex::new(std::collections::HashMap::new())),
            batch_runtime: crate::batch::BatchRuntimeRegistry::new(),
            app_data_dir: dir.path().to_path_buf(),
            log_dir: dir.path().join("logs"),
        };

        let created = state
            .db
            .run(|conn| {
                repo::upsert_provider(
                    conn,
                    UpsertProviderParams {
                        id: None,
                        preset: "siliconflow".into(),
                        name: "硅基流动".into(),
                        base_url: "https://api.siliconflow.cn/v1".into(),
                        supports_models_api: true,
                        enabled_models: vec!["Qwen/Qwen2.5-7B-Instruct".into()],
                        manual_models: vec![],
                        model_pricing: HashMap::new(),
                        is_enabled: true,
                        sort_order: None,
                    },
                )
            })
            .await
            .unwrap();

        state
            .secrets
            .set_secret(provider_secret_name(&created.id), "sk-test-001".into())
            .await
            .unwrap();

        let dto = hydrate_provider_dto(created.clone(), &state).await.unwrap();
        assert!(dto.has_api_key);
        assert!(dto.requires_api_key);

        // Assign provider to both model slots
        let slot = crate::models::ModelSlot {
            provider_id: created.id.clone(),
            model_id: "Qwen/Qwen2.5-7B-Instruct".into(),
        };
        let slot_clone = slot.clone();
        state
            .db
            .run(move |conn| {
                repo::save_app_settings_patch(
                    conn,
                    SettingsPatch {
                        query_generation_slot: Some(Some(slot.clone())),
                        batch_analysis_slot: Some(Some(slot_clone)),
                        pubmed_email: None,
                        pubmed_tool: None,
                        default_concurrency: None,
                        default_timeout_secs: None,
                        default_download_limit: None,
                        disable_thinking_for_reasoning_models: None,
                        include_translation_in_analysis: None,
                        enable_screening_mode: None,
                        theme: None,
                        language: None,
                        onboarding_completed: None,
                        auto_check_updates: None,
                        update_feed_url: None,
                    },
                )
            })
            .await
            .unwrap();

        // Soft deleting provider must clear slots and allow secret removal
        let id = created.id.clone();
        state
            .db
            .run(move |conn| repo::soft_delete_provider(conn, &id))
            .await
            .unwrap();
        state
            .secrets
            .delete_secret(provider_secret_name(&created.id))
            .await
            .unwrap();

        let settings = load_settings_with_secret_flags(&state).await.unwrap();
        assert_eq!(settings.query_generation_slot, None);
        assert_eq!(settings.batch_analysis_slot, None);
        assert!(
            !state
                .secrets
                .has_secret(provider_secret_name(&created.id))
                .await
                .unwrap()
        );
    }

    #[tokio::test]
    async fn dashboard_summary_active_downloads_and_h4_status_restoration() {
        // H4: verify post-download status helper never fabricates an AI batch pause
        assert_eq!(
            m2::resolve_post_download_project_status("idle", None),
            ("idle".to_string(), None)
        );
        assert_eq!(
            m2::resolve_post_download_project_status("paused", Some("user_cancelled_download")),
            ("idle".to_string(), None)
        );
        assert_eq!(
            m2::resolve_post_download_project_status("paused", Some("user_paused")),
            ("paused".to_string(), Some("user_paused".to_string()))
        );

        let dir = tempdir().unwrap();
        let db = Database::open_in_memory().unwrap();
        let secrets = SecretManager::new_vault_only_for_test(dir.path().to_path_buf()).unwrap();
        let state = AppState {
            db: db.clone(),
            secrets,
            http_client: build_http_client().unwrap(),
            ncbi_limiter: crate::pubmed::NcbiRateLimiter::new(),
            easyscholar_limiter: crate::easyscholar::EasyScholarRateLimiter::new(),
            download_tokens: std::sync::Arc::new(std::sync::Mutex::new(std::collections::HashMap::new())),
            active_downloads: std::sync::Arc::new(std::sync::Mutex::new(std::collections::HashMap::new())),
            batch_runtime: crate::batch::BatchRuntimeRegistry::new(),
            app_data_dir: dir.path().to_path_buf(),
            log_dir: dir.path().join("logs"),
        };

        // Populate 2 projects sharing 1 paper (1 reused cache), 1 active journal cache + 1 expired, 1 paused batch, 1 active download
        let (p1_id, p2_id) = state
            .db
            .run(|conn| {
                let p1 = crate::projects::create_project(
                    conn,
                    crate::models::CreateProjectInput {
                        name: "Dashboard P1".into(),
                        source_mode: Some("pubmed_online".into()),
                        ..Default::default()
                    },
                )?;
                let p2 = crate::projects::create_project(
                    conn,
                    crate::models::CreateProjectInput {
                        name: "Dashboard P2".into(),
                        source_mode: Some("local_import".into()),
                        template_id: p1.template_id.clone(),
                        ..Default::default()
                    },
                )?;

                let paper = crate::models::PaperCandidate {
                    pmid: Some("70001".into()),
                    doi: Some("10.1000/dash-1".into()),
                    title: "Dashboard Paper".into(),
                    authors: vec!["Alice".into()],
                    journal_full: Some("Nature".into()),
                    journal_abbr: None,
                    publication_year: Some(2025),
                    keywords: vec![],
                    abstract_text: Some("Abs".into()),
                    extra_fields: Default::default(),
                    raw_record: None,
                    source_type: "pubmed_online".into(),
                    source_file: None,
                };
                crate::dedup::ingest_papers_batch(conn, &p1.id, vec![paper.clone()])?;
                let paper_id = crate::projects::list_project_papers(conn, &p1.id, Default::default())?[0]
                    .paper_id
                    .clone();
                let aid = crate::db::new_id();
                let now = crate::db::now_ms();
                conn.execute(
                    "INSERT INTO analysis_results (id, paper_id, project_id, template_id, template_version, provider_id, model_id, status, attempts, title_zh, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, 'prov-1', 'm1', 'succeeded', 1, '仪表盘中文标题', ?6, ?6)",
                    rusqlite::params![aid, paper_id, p1.id, p1.template_id.as_deref().unwrap(), p1.template_version.unwrap(), now],
                )?;
                conn.execute(
                    "UPDATE project_papers SET active_analysis_id = ?2 WHERE project_id = ?1 AND paper_id = ?3",
                    rusqlite::params![p1.id, aid, paper_id],
                )?;
                // Ingest into P2 -> cross-project cache hit!
                crate::dedup::ingest_papers_batch(conn, &p2.id, vec![paper])?;
                // Mark P2 as paused AI batch
                conn.execute(
                    "UPDATE projects SET status = 'paused', pause_reason = 'user_paused' WHERE id = ?1",
                    rusqlite::params![p2.id],
                )?;

                // Add 1 valid cached journal + 1 expired cached journal
                let valid_j = crate::easyscholar::parse_easyscholar_response(
                    "Nature",
                    &serde_json::json!({"code":200,"data":{"officialRank":{"all":{"sciif":"50.5"}}}}),
                )?;
                crate::easyscholar::save_cached_journal_metrics(conn, &valid_j)?;
                let exp_j = crate::easyscholar::parse_easyscholar_response(
                    "Expired Journal",
                    &serde_json::json!({"code":200,"data":{"officialRank":{"all":{"sciif":"1.0"}}}}),
                )?;
                crate::easyscholar::save_cached_journal_metrics(conn, &exp_j)?;
                conn.execute(
                    "UPDATE journal_metrics_cache SET expires_at = 1 WHERE journal_norm = 'expired journal'",
                    [],
                )?;

                Ok((p1.id, p2.id))
            })
            .await
            .unwrap();

        // H5: Simulate an active PubMed download snapshot
        state.active_downloads.lock().unwrap().insert(
            p1_id.clone(),
            crate::models::PubMedDownloadProgressEvent {
                project_id: p1_id.clone(),
                fetched: 40,
                target: 100,
                inserted_new: 35,
                deduplicated_merged: 5,
                reused_cache: 0,
                status: "running".into(),
                message: "已拉取 40/100 篇".into(),
            },
        );
        assert_eq!(m2::snapshot_active_downloads(&state).len(), 1);

        let dash = build_dashboard_summary(&state).await.unwrap();
        assert_eq!(dash.total_unique_papers, 1);
        assert_eq!(dash.total_cached_journals, 1); // expired journal excluded!
        assert_eq!(dash.total_cache_reused_analyses, 1);
        assert_eq!(dash.active_downloads.len(), 1);
        assert_eq!(dash.active_downloads[0].fetched, 40);
        assert_eq!(dash.active_batches.len(), 1);
        assert_eq!(dash.active_batches[0].project_id, p2_id);
        assert_eq!(dash.recent_projects.len(), 2);
        let p1_sum = dash.recent_projects.iter().find(|p| p.id == p1_id).unwrap();
        assert_eq!(p1_sum.translated_count, 1);
    }
}
