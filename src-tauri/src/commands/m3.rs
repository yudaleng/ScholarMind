use std::collections::HashMap;
use std::sync::Arc;

use tauri::{AppHandle, State};

use crate::batch::clients::ReqwestLlmChatClient;
use crate::batch::{
    build_db_snapshot, execute_batch_pipeline_registered,
    get_paper_analysis_detail as fetch_analysis_detail, prepare_batch_analysis as compute_batch_prep,
    BatchEventSink, BatchRunConfig, BatchTargetMode, TauriBatchEventSink,
};
use crate::db::repo;
use crate::easyscholar::{
    get_project_journal_metrics_map, metric_catalog, refresh_project_journal_metrics as run_es_refresh,
    ReqwestEasyScholarClient,
};
use crate::error::{AppError, AppResult};
use crate::llm::presets::{lookup_siliconflow_pricing, preset_requires_api_key};
use crate::models::{
    AnalysisDetailDto, BatchAnalysisOptions, BatchPreparationSummary, BatchProgressSnapshot,
    JournalMetricsDto, JournalMetricsRefreshResult, MetricDefinition, SaveTemplateInput,
    TemplateDto, TemplatePromptPreview,
};
use crate::secrets::{provider_secret_name, EASYSCHOLAR_SECRET_KEY};
use crate::state::AppState;
use crate::templates;

// ── Templates Center IPC ──────────────────────────────────────────────────

#[tauri::command]
pub async fn save_template(
    state: State<'_, AppState>,
    input: SaveTemplateInput,
) -> AppResult<TemplateDto> {
    state
        .db
        .run(move |conn| templates::save_template(conn, input))
        .await
}

#[tauri::command]
pub async fn duplicate_template(
    state: State<'_, AppState>,
    template_id: String,
    new_name: Option<String>,
) -> AppResult<TemplateDto> {
    state
        .db
        .run(move |conn| templates::duplicate_template(conn, &template_id, new_name))
        .await
}

#[tauri::command]
pub async fn delete_template(state: State<'_, AppState>, template_id: String) -> AppResult<()> {
    state
        .db
        .run(move |conn| templates::delete_template(conn, &template_id))
        .await
}

#[tauri::command]
pub async fn preview_template_prompt(
    input: SaveTemplateInput,
    sample_abstract: Option<String>,
    include_translation: Option<bool>,
) -> AppResult<TemplatePromptPreview> {
    let inc_trans = include_translation.unwrap_or(false);
    tokio::task::spawn_blocking(move || {
        templates::preview_template_prompt(input, sample_abstract, inc_trans)
    })
    .await
    .map_err(|err| AppError::Internal(format!("模板预览任务异常：{err}")))?
}

#[tauri::command]
pub async fn export_template_json(
    state: State<'_, AppState>,
    template_id: String,
) -> AppResult<String> {
    state
        .db
        .run(move |conn| templates::export_template_json(conn, &template_id))
        .await
}

#[tauri::command]
pub async fn import_template_json(
    state: State<'_, AppState>,
    json_text: String,
) -> AppResult<TemplateDto> {
    state
        .db
        .run(move |conn| templates::import_template_json(conn, &json_text))
        .await
}

// ── EasyScholar 41 Metrics IPC ────────────────────────────────────────────

#[tauri::command]
pub async fn list_easyscholar_metric_catalog() -> AppResult<Vec<MetricDefinition>> {
    Ok(metric_catalog())
}

#[tauri::command]
pub async fn get_project_journal_metrics(
    state: State<'_, AppState>,
    project_id: String,
) -> AppResult<HashMap<String, JournalMetricsDto>> {
    state
        .db
        .run(move |conn| get_project_journal_metrics_map(conn, &project_id))
        .await
}

#[tauri::command]
pub async fn refresh_project_journal_metrics(
    state: State<'_, AppState>,
    project_id: String,
    force_refresh: Option<bool>,
) -> AppResult<JournalMetricsRefreshResult> {
    let es_key = state
        .secrets
        .get_secret(EASYSCHOLAR_SECRET_KEY.to_string())
        .await?;
    let client = ReqwestEasyScholarClient::new(state.http_client.clone());
    run_es_refresh(
        &state.db,
        &client,
        &state.easyscholar_limiter,
        &project_id,
        es_key.as_deref(),
        force_refresh.unwrap_or(false),
        None,
    )
    .await
}

// ── Batch Analysis Scheduler IPC ──────────────────────────────────────────

async fn resolve_batch_run_config(
    state: &AppState,
    project_id: String,
    mode: BatchTargetMode,
    options: BatchAnalysisOptions,
) -> AppResult<BatchRunConfig> {
    let settings = state
        .db
        .run(|conn| repo::load_app_settings(conn, false, false))
        .await?;

    let slot = settings.batch_analysis_slot.ok_or_else(|| {
        AppError::Validation(
            "尚未配置「批量文献分析模型」槽位，请先在「设置 → 双模型槽位」中指定接入商与模型".into(),
        )
    })?;

    let pid_lookup = slot.provider_id.clone();
    let provider = state
        .db
        .run(move |conn| repo::get_provider(conn, &pid_lookup))
        .await?
        .ok_or_else(|| AppError::NotFound("批量分析模型槽位对应的接入商不存在".into()))?;
    repo::ensure_provider_enabled(&provider, "启动批量文献分析")?;

    let api_key = state
        .secrets
        .get_secret(provider_secret_name(&provider.id))
        .await?;

    if preset_requires_api_key(&provider.preset, &provider.base_url)
        && api_key.as_deref().unwrap_or("").trim().is_empty()
    {
        return Err(AppError::Validation(format!(
            "接入商「{}」尚未配置 API Key，请先在设置中保存密钥",
            provider.name
        )));
    }

    let es_key = state
        .secrets
        .get_secret(EASYSCHOLAR_SECRET_KEY.to_string())
        .await?;

    let pricing = provider
        .model_pricing
        .get(&slot.model_id)
        .or_else(|| provider.model_pricing.get(&slot.model_id.to_ascii_lowercase()))
        .cloned()
        .or_else(|| {
            if provider.preset == "siliconflow" {
                lookup_siliconflow_pricing(&slot.model_id)
            } else {
                None
            }
        });

    let pid_for_proj = project_id.clone();
    let project_include_translation = state
        .db
        .run(move |conn| {
            crate::projects::get_project_summary(conn, &pid_for_proj)
                .map(|p| p.include_translation)
        })
        .await
        .unwrap_or(settings.include_translation_in_analysis);

    Ok(BatchRunConfig {
        project_id,
        mode,
        concurrency: options
            .concurrency
            .unwrap_or(settings.default_concurrency)
            .clamp(1, 10),
        timeout_secs: options
            .timeout_secs
            .unwrap_or(settings.default_timeout_secs)
            .clamp(15, 600) as u64,
        include_easyscholar: options.include_easyscholar.unwrap_or(true),
        disable_thinking: options
            .disable_thinking
            .unwrap_or(settings.disable_thinking_for_reasoning_models),
        include_translation: options
            .include_translation
            .unwrap_or(project_include_translation),
        rerun_missing_translation: options.rerun_missing_translation.unwrap_or(false),
        provider_id: provider.id,
        provider_preset: provider.preset,
        base_url: provider.base_url,
        api_key,
        model_id: slot.model_id,
        model_pricing: pricing,
        easyscholar_key: es_key,
        base_backoff_ms: 1000,
    })
}

async fn launch_batch_task_checked(
    app: AppHandle,
    state: &AppState,
    config: BatchRunConfig,
) -> AppResult<BatchProgressSnapshot> {
    let project_id = config.project_id.clone();

    // P1-2: Synchronously validate project + bound template exist BEFORE spawning or registering
    let pid_check = project_id.clone();
    state
        .db
        .run(move |conn| {
            let proj = crate::projects::get_project_summary(conn, &pid_check)?;
            let tid = proj
                .template_id
                .as_deref()
                .ok_or_else(|| AppError::Validation("该项目尚未绑定分析模板".into()))?;
            let _ = templates::get_template_including_deleted(conn, tid)?;
            Ok(())
        })
        .await?;

    // Synchronously acquire per-project run lock so duplicate launches fail cleanly via IPC
    let (token, pause_reason_slot) = state.batch_runtime.register_run(&project_id)?;

    let app_state = state.clone();
    let llm_client = Arc::new(ReqwestLlmChatClient::new(app_state.http_client.clone()));
    let es_client = Arc::new(ReqwestEasyScholarClient::new(app_state.http_client.clone()));
    let sink = Arc::new(TauriBatchEventSink::new(app));

    tokio::spawn(async move {
        let pid = config.project_id.clone();
        let db_err = app_state.db.clone();
        let rt_err = app_state.batch_runtime.clone();
        let sink_err = Arc::clone(&sink);
        if let Err(err) = execute_batch_pipeline_registered(
            app_state.db,
            app_state.batch_runtime,
            llm_client,
            es_client,
            app_state.easyscholar_limiter,
            sink,
            config,
            token,
            pause_reason_slot,
        )
        .await
        {
            log::error!("Batch pipeline failed for project {}: {}", pid, err);
            let pid_db = pid.clone();
            let _ = db_err
                .run(move |conn| {
                    let _ = conn.execute(
                        "UPDATE projects SET status = 'failed', pause_reason = 'pipeline_error', updated_at = ?2 WHERE id = ?1 AND status = 'running'",
                        rusqlite::params![pid_db, crate::db::now_ms()],
                    );
                    Ok(())
                })
                .await;
            let entry = rt_err.push_log(&pid, "error", "analysis", format!("批量任务异常终止：{err}"));
            sink_err.emit_log(&pid, &entry);
            if let Ok(mut snap) = build_db_snapshot(&db_err, &rt_err, &pid).await {
                snap.status = "failed".into();
                snap.pause_reason = Some("pipeline_error".into());
                snap.active_stage = "idle".into();
                snap.logs = rt_err.get_logs(&pid);
                rt_err.update_snapshot(snap.clone());
                sink_err.emit_state(&snap);
            }
        }
    });

    let mut snap = build_db_snapshot(&state.db, &state.batch_runtime, &project_id).await?;
    snap.status = "running".into();
    Ok(snap)
}

#[tauri::command]
pub async fn prepare_batch_analysis(
    state: State<'_, AppState>,
    project_id: String,
    options: Option<BatchAnalysisOptions>,
) -> AppResult<BatchPreparationSummary> {
    let opts = options.unwrap_or_default();
    let settings = state
        .db
        .run(|conn| repo::load_app_settings(conn, false, false))
        .await?;

    let has_batch_key = match &settings.batch_analysis_slot {
        Some(slot) => state
            .secrets
            .has_secret(provider_secret_name(&slot.provider_id))
            .await?,
        None => false,
    };
    let has_es_key = state
        .secrets
        .has_secret(EASYSCHOLAR_SECRET_KEY.to_string())
        .await?;

    state
        .db
        .run(move |conn| compute_batch_prep(conn, &project_id, has_batch_key, has_es_key, &opts))
        .await
}

#[tauri::command]
pub async fn start_batch_analysis(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    options: Option<BatchAnalysisOptions>,
) -> AppResult<BatchProgressSnapshot> {
    let opts = options.unwrap_or_default();
    let config =
        resolve_batch_run_config(&state, project_id, BatchTargetMode::PendingOnly, opts).await?;
    launch_batch_task_checked(app, state.inner(), config).await
}

#[tauri::command]
pub async fn pause_batch_analysis(
    state: State<'_, AppState>,
    project_id: String,
) -> AppResult<bool> {
    Ok(state
        .batch_runtime
        .pause_project(&project_id, "user_paused"))
}

#[tauri::command]
pub async fn resume_batch_analysis(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    options: Option<BatchAnalysisOptions>,
) -> AppResult<BatchProgressSnapshot> {
    start_batch_analysis(app, state, project_id, options).await
}

#[tauri::command]
pub async fn rerun_single_paper(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    paper_id: String,
) -> AppResult<BatchProgressSnapshot> {
    let config = resolve_batch_run_config(
        &state,
        project_id,
        BatchTargetMode::ForceSinglePaper(paper_id),
        BatchAnalysisOptions {
            concurrency: Some(1),
            include_easyscholar: Some(false),
            ..Default::default()
        },
    )
    .await?;
    launch_batch_task_checked(app, state.inner(), config).await
}

#[tauri::command]
pub async fn retry_failed_papers(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    include_unknown_billed: Option<bool>,
) -> AppResult<BatchProgressSnapshot> {
    let config = resolve_batch_run_config(
        &state,
        project_id,
        BatchTargetMode::RetryFailed {
            include_unknown_billed: include_unknown_billed.unwrap_or(false),
        },
        BatchAnalysisOptions {
            include_easyscholar: Some(false),
            ..Default::default()
        },
    )
    .await?;
    launch_batch_task_checked(app, state.inner(), config).await
}

#[tauri::command]
pub async fn get_batch_runtime_status(
    state: State<'_, AppState>,
    project_id: String,
) -> AppResult<BatchProgressSnapshot> {
    build_db_snapshot(&state.db, &state.batch_runtime, &project_id).await
}

#[tauri::command]
pub async fn get_paper_analysis_detail(
    state: State<'_, AppState>,
    project_id: String,
    paper_id: String,
) -> AppResult<Option<AnalysisDetailDto>> {
    state
        .db
        .run(move |conn| fetch_analysis_detail(conn, &project_id, &paper_id))
        .await
}

#[tauri::command]
pub async fn pause_all_and_exit(app: AppHandle, state: State<'_, AppState>) -> AppResult<()> {
    let cancelled_dl_ids: Vec<String> = if let Ok(mut tokens) = state.download_tokens.lock() {
        let mut ids = Vec::with_capacity(tokens.len());
        for (pid, tok) in tokens.drain() {
            tok.cancel();
            ids.push(pid);
        }
        ids
    } else {
        vec![]
    };
    if let Ok(mut active) = state.active_downloads.lock() {
        active.clear();
    }

    let paused_ids = state.batch_runtime.pause_all_active("user_closed_window");
    if !paused_ids.is_empty() || !cancelled_dl_ids.is_empty() {
        let _ = state
            .db
            .run(move |conn| {
                let now = crate::db::now_ms();
                for pid in paused_ids {
                    let _ = conn.execute(
                        "UPDATE projects SET status = 'paused', pause_reason = 'user_closed_window', updated_at = ?2 WHERE id = ?1 AND status = 'running'",
                        rusqlite::params![pid, now],
                    );
                }
                // H4: Reset interrupted downloads to `idle` rather than `paused`
                for pid in cancelled_dl_ids {
                    let _ = conn.execute(
                        "UPDATE projects SET status = 'idle', pause_reason = NULL, updated_at = ?2 WHERE id = ?1 AND status = 'downloading'",
                        rusqlite::params![pid, now],
                    );
                }
                Ok(())
            })
            .await;
    }
    tokio::time::sleep(std::time::Duration::from_millis(250)).await;
    app.exit(0);
    Ok(())
}
