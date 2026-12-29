use rusqlite::params;
use tauri::{AppHandle, Emitter, State};
use tokio_util::sync::CancellationToken;

use crate::db::{now_ms, repo};
use crate::dedup::ingest_papers_batch;
use crate::error::{AppError, AppResult};
use crate::importers;
use crate::llm::presets::preset_requires_api_key;
use crate::models::{
    CreateProjectInput, FileImportSummary, GeneratedQueryResult, ImportBatchResult,
    ImportFileItem, InspectedImportFile, ProjectDetailDto, ProjectPaperDetailDto,
    ProjectPaperItemDto, ProjectPapersQuery, ProjectSummaryDto, PubMedDownloadProgressEvent,
    PubMedDownloadRequest, PubMedDownloadSummary, PubMedSearchCountResult, UpdateProjectInput,
};
use crate::projects;
use crate::pubmed::{
    fetch_pubmed_xml_batch, generate_pubmed_query_via_llm, search_pubmed_count as run_esearch,
    EfetchBatchParams, EFETCH_BATCH_SIZE,
};
use crate::secrets::{provider_secret_name, PUBMED_API_KEY_SECRET};
use crate::state::AppState;

const PUBMED_PROGRESS_EVENT: &str = "pubmed://download-progress";

// ── Multi-project IPC ─────────────────────────────────────────────────────

#[tauri::command]
pub async fn list_projects(state: State<'_, AppState>) -> AppResult<Vec<ProjectSummaryDto>> {
    state.db.run(|conn| projects::list_projects(conn)).await
}

#[tauri::command]
pub async fn create_project(
    state: State<'_, AppState>,
    input: CreateProjectInput,
) -> AppResult<ProjectSummaryDto> {
    state
        .db
        .run(move |conn| projects::create_project(conn, input))
        .await
}

#[tauri::command]
pub async fn update_project(
    state: State<'_, AppState>,
    project_id: String,
    input: UpdateProjectInput,
) -> AppResult<ProjectSummaryDto> {
    state
        .db
        .run(move |conn| projects::update_project(conn, &project_id, input))
        .await
}

#[tauri::command]
pub async fn clone_project_config(
    state: State<'_, AppState>,
    project_id: String,
    new_name: Option<String>,
) -> AppResult<ProjectSummaryDto> {
    state
        .db
        .run(move |conn| projects::clone_project_config(conn, &project_id, new_name))
        .await
}

#[tauri::command]
pub async fn delete_project(state: State<'_, AppState>, project_id: String) -> AppResult<()> {
    // Cancel any active PubMed download AND any active batch analysis on this project first
    if let Ok(mut tokens) = state.download_tokens.lock() {
        if let Some(tok) = tokens.remove(&project_id) {
            tok.cancel();
        }
    }
    let _ = state
        .batch_runtime
        .pause_project(&project_id, "project_deleted");
    state
        .db
        .run(move |conn| projects::delete_project(conn, &project_id))
        .await
}

#[tauri::command]
pub async fn get_project_detail(
    state: State<'_, AppState>,
    project_id: String,
) -> AppResult<ProjectDetailDto> {
    state
        .db
        .run(move |conn| projects::get_project_detail(conn, &project_id))
        .await
}

#[tauri::command]
pub async fn list_project_papers(
    state: State<'_, AppState>,
    project_id: String,
    query: Option<ProjectPapersQuery>,
) -> AppResult<Vec<ProjectPaperItemDto>> {
    let q = query.unwrap_or_default();
    state
        .db
        .run(move |conn| projects::list_project_papers(conn, &project_id, q))
        .await
}

#[tauri::command]
pub async fn get_project_paper_detail(
    state: State<'_, AppState>,
    project_id: String,
    paper_id: String,
) -> AppResult<ProjectPaperDetailDto> {
    state
        .db
        .run(move |conn| projects::get_project_paper_detail(conn, &project_id, &paper_id))
        .await
}

#[tauri::command]
pub async fn remove_project_papers(
    state: State<'_, AppState>,
    project_id: String,
    paper_ids: Vec<String>,
) -> AppResult<usize> {
    state
        .db
        .run(move |conn| projects::remove_project_papers(conn, &project_id, &paper_ids))
        .await
}

// ── PubMed Online Search & Cancelable Download IPC ────────────────────────

#[tauri::command]
pub async fn generate_pubmed_query(
    state: State<'_, AppState>,
    question: String,
) -> AppResult<GeneratedQueryResult> {
    let settings = state
        .db
        .run(|conn| repo::load_app_settings(conn, false, false))
        .await?;

    let slot = settings.query_generation_slot.ok_or_else(|| {
        AppError::Validation(
            "尚未配置「检索式生成模型」槽位，请先在「设置 → 双模型槽位」中指定接入商与模型".into(),
        )
    })?;

    let provider_id = slot.provider_id.clone();
    let provider = state
        .db
        .run(move |conn| repo::get_provider(conn, &provider_id))
        .await?
        .ok_or_else(|| {
            AppError::NotFound("检索式生成槽位绑定的接入商不存在，请前往设置重新选定".into())
        })?;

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

    generate_pubmed_query_via_llm(
        &state.http_client,
        &provider.id,
        &provider.preset,
        &provider.base_url,
        api_key.as_deref(),
        &slot.model_id,
        &question,
        settings.disable_thinking_for_reasoning_models,
    )
    .await
}

#[tauri::command]
pub async fn search_pubmed_count(
    state: State<'_, AppState>,
    query: String,
) -> AppResult<PubMedSearchCountResult> {
    let settings = state
        .db
        .run(|conn| repo::load_app_settings(conn, false, false))
        .await?;
    let ncbi_key = state
        .secrets
        .get_secret(PUBMED_API_KEY_SECRET.to_string())
        .await?;

    run_esearch(
        &state.http_client,
        &state.ncbi_limiter,
        &query,
        &settings.pubmed_email,
        &settings.pubmed_tool,
        ncbi_key.as_deref(),
    )
    .await
}

#[tauri::command]
pub async fn cancel_pubmed_download(
    state: State<'_, AppState>,
    project_id: String,
) -> AppResult<bool> {
    let guard = state
        .download_tokens
        .lock()
        .map_err(|_| AppError::Internal("下载任务锁损坏".into()))?;
    if let Some(token) = guard.get(&project_id) {
        token.cancel();
        Ok(true)
    } else {
        Ok(false)
    }
}

#[tauri::command]
pub async fn download_pubmed_papers(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
    request: PubMedDownloadRequest,
) -> AppResult<PubMedDownloadSummary> {
    let query = request.query.trim().to_string();
    if query.is_empty() {
        return Err(AppError::Validation("检索式不能为空".into()));
    }
    let limit = request.limit.clamp(1, 5000) as usize;

    // Verify project exists
    let pid_check = project_id.clone();
    state
        .db
        .run(move |conn| projects::get_project_summary(conn, &pid_check))
        .await?;

    let settings = state
        .db
        .run(|conn| repo::load_app_settings(conn, false, false))
        .await?;
    if settings.pubmed_email.trim().is_empty() {
        return Err(AppError::Validation(
            "请先在「设置 → PubMed & EasyScholar」中填写联系邮箱，再下载文献".into(),
        ));
    }
    let ncbi_key = state
        .secrets
        .get_secret(PUBMED_API_KEY_SECRET.to_string())
        .await?;

    // Register cancellation token; reject concurrent download on same project
    let token = CancellationToken::new();
    {
        let mut guard = state
            .download_tokens
            .lock()
            .map_err(|_| AppError::Internal("下载任务锁损坏".into()))?;
        if guard.contains_key(&project_id) {
            return Err(AppError::Validation("该项目正在下载 PubMed 文献，请勿重复启动".into()));
        }
        guard.insert(project_id.clone(), token.clone());
    }

    let result = execute_pubmed_download(
        &app,
        &state,
        &project_id,
        &query,
        request,
        limit,
        &settings.pubmed_email,
        &settings.pubmed_tool,
        ncbi_key.as_deref(),
        token,
    )
    .await;

    // Always clean up token on exit
    if let Ok(mut guard) = state.download_tokens.lock() {
        guard.remove(&project_id);
    }

    result
}

#[allow(clippy::too_many_arguments)]
async fn execute_pubmed_download(
    app: &AppHandle,
    state: &AppState,
    project_id: &str,
    query: &str,
    request: PubMedDownloadRequest,
    limit: usize,
    email: &str,
    tool: &str,
    ncbi_key: Option<&str>,
    token: CancellationToken,
) -> AppResult<PubMedDownloadSummary> {
    // Obtain WebEnv & query_key if not already supplied
    let (web_env, query_key, hit_count) = match (
        request.web_env.filter(|s| !s.trim().is_empty()),
        request.query_key.filter(|s| !s.trim().is_empty()),
        request.hit_count,
    ) {
        (Some(we), Some(qk), Some(hc)) => (we, qk, hc),
        _ => {
            let searched =
                run_esearch(&state.http_client, &state.ncbi_limiter, query, email, tool, ncbi_key)
                    .await?;
            (searched.web_env, searched.query_key, searched.hit_count)
        }
    };

    let target = (hit_count as usize).min(limit);

    // Mark project as downloading + persist query metadata
    {
        let pid = project_id.to_string();
        let q = query.to_string();
        let question = request.question.clone();
        let ai_q = request.ai_generated_query.clone();
        let hc = hit_count as i64;
        let dl_limit = limit as i64;
        state
            .db
            .run(move |conn| {
                let now = now_ms();
                conn.execute(
                    r#"
                    UPDATE projects
                    SET status = 'downloading',
                        pause_reason = NULL,
                        query_question = COALESCE(?2, query_question),
                        ai_generated_query = COALESCE(?3, ai_generated_query),
                        executed_query = ?4,
                        pubmed_hit_count = ?5,
                        download_limit = ?6,
                        updated_at = ?7
                    WHERE id = ?1
                    "#,
                    params![pid, question, ai_q, q, hc, dl_limit, now],
                )?;
                Ok(())
            })
            .await?;
    }

    if target == 0 {
        let pid = project_id.to_string();
        state
            .db
            .run(move |conn| {
                conn.execute(
                    "UPDATE projects SET status = 'idle', updated_at = ?2 WHERE id = ?1",
                    params![pid, now_ms()],
                )?;
                Ok(())
            })
            .await?;
        let summary = PubMedDownloadSummary {
            project_id: project_id.to_string(),
            fetched: 0,
            target: 0,
            inserted_new: 0,
            deduplicated_merged: 0,
            reused_cache: 0,
            cancelled: false,
            message: "PubMed 命中数为 0，无需下载".into(),
        };
        let _ = app.emit(
            PUBMED_PROGRESS_EVENT,
            PubMedDownloadProgressEvent {
                project_id: project_id.to_string(),
                fetched: 0,
                target: 0,
                inserted_new: 0,
                deduplicated_merged: 0,
                reused_cache: 0,
                status: "completed".into(),
                message: summary.message.clone(),
            },
        );
        return Ok(summary);
    }

    let _ = app.emit(
        PUBMED_PROGRESS_EVENT,
        PubMedDownloadProgressEvent {
            project_id: project_id.to_string(),
            fetched: 0,
            target,
            inserted_new: 0,
            deduplicated_merged: 0,
            reused_cache: 0,
            status: "running".into(),
            message: format!("开始分片拉取 PubMed 文献（目标 {target} 篇）…"),
        },
    );

    let mut fetched = 0usize;
    let mut inserted_new = 0usize;
    let mut deduplicated_merged = 0usize;
    let mut reused_cache = 0usize;
    let mut cancelled = false;

    while fetched < target {
        if token.is_cancelled() {
            cancelled = true;
            break;
        }

        let batch_size = EFETCH_BATCH_SIZE.min(target - fetched);
        let batch_fut = fetch_pubmed_xml_batch(
            &state.http_client,
            &state.ncbi_limiter,
            EfetchBatchParams {
                web_env: &web_env,
                query_key: &query_key,
                retstart: fetched,
                retmax: batch_size,
                email,
                tool,
                api_key: ncbi_key,
            },
        );

        let batch_res = tokio::select! {
            _ = token.cancelled() => {
                cancelled = true;
                break;
            }
            res = batch_fut => res,
        };

        let candidates = match batch_res {
            Ok(list) => list,
            Err(err) => {
                let pid = project_id.to_string();
                let reason = err.to_string();
                let _ = state
                    .db
                    .run(move |conn| {
                        conn.execute(
                            "UPDATE projects SET status = 'paused', pause_reason = ?2, updated_at = ?3 WHERE id = ?1",
                            params![pid, reason, now_ms()],
                        )?;
                        Ok(())
                    })
                    .await;
                let _ = app.emit(
                    PUBMED_PROGRESS_EVENT,
                    PubMedDownloadProgressEvent {
                        project_id: project_id.to_string(),
                        fetched,
                        target,
                        inserted_new,
                        deduplicated_merged,
                        reused_cache,
                        status: "failed".into(),
                        message: format!("下载中断（已保留 {fetched} 篇）：{err}"),
                    },
                );
                return Err(err);
            }
        };

        if candidates.is_empty() {
            break;
        }

        let batch_count = candidates.len();
        let pid_ingest = project_id.to_string();
        let stats = state
            .db
            .run(move |conn| {
                let s = ingest_papers_batch(conn, &pid_ingest, candidates)?;
                projects::mark_project_source_mode_after_ingest(conn, &pid_ingest, "pubmed_online")?;
                Ok(s)
            })
            .await?;

        fetched += batch_count;
        inserted_new += stats.inserted_new;
        deduplicated_merged += stats.deduplicated_merged;
        reused_cache += stats.reused_cache;

        let _ = app.emit(
            PUBMED_PROGRESS_EVENT,
            PubMedDownloadProgressEvent {
                project_id: project_id.to_string(),
                fetched: fetched.min(target),
                target,
                inserted_new,
                deduplicated_merged,
                reused_cache,
                status: "running".into(),
                message: format!("已拉取 {}/{} 篇（新增 {}，去重合并 {}）", fetched.min(target), target, inserted_new, deduplicated_merged),
            },
        );

        if batch_count < batch_size {
            break;
        }
    }

    let final_status = if cancelled { "paused" } else { "idle" };
    let pause_reason = if cancelled {
        Some("user_cancelled_download".to_string())
    } else {
        None
    };

    let pid_done = project_id.to_string();
    let status_owned = final_status.to_string();
    state
        .db
        .run(move |conn| {
            conn.execute(
                "UPDATE projects SET status = ?2, pause_reason = ?3, updated_at = ?4 WHERE id = ?1",
                params![pid_done, status_owned, pause_reason, now_ms()],
            )?;
            Ok(())
        })
        .await?;

    let message = if cancelled {
        format!("已取消下载，已安全保留已拉取的 {fetched} 篇文献（新增 {inserted_new}，合并 {deduplicated_merged}）")
    } else {
        format!("下载完成：共拉取 {fetched} 篇（新增 {inserted_new}，去重合并 {deduplicated_merged}，复用缓存 {reused_cache}）")
    };

    let _ = app.emit(
        PUBMED_PROGRESS_EVENT,
        PubMedDownloadProgressEvent {
            project_id: project_id.to_string(),
            fetched,
            target,
            inserted_new,
            deduplicated_merged,
            reused_cache,
            status: if cancelled { "cancelled" } else { "completed" }.into(),
            message: message.clone(),
        },
    );

    Ok(PubMedDownloadSummary {
        project_id: project_id.to_string(),
        fetched,
        target,
        inserted_new,
        deduplicated_merged,
        reused_cache,
        cancelled,
        message,
    })
}

// ── Local Multi-Format Importers IPC ──────────────────────────────────────

#[tauri::command]
pub async fn inspect_import_files(paths: Vec<String>) -> AppResult<Vec<InspectedImportFile>> {
    tokio::task::spawn_blocking(move || {
        let mut results = Vec::with_capacity(paths.len());
        for p in paths {
            match importers::inspect_file(&p) {
                Ok(info) => results.push(info),
                Err(err) => results.push(InspectedImportFile {
                    path: p.clone(),
                    file_name: p,
                    size_bytes: 0,
                    detected_source_type: "unknown".into(),
                    supported: false,
                    note: Some(err.to_string()),
                }),
            }
        }
        Ok(results)
    })
    .await
    .map_err(|err| AppError::Internal(format!("检查文件任务异常：{err}")))?
}

#[tauri::command]
pub async fn import_local_files(
    state: State<'_, AppState>,
    project_id: String,
    files: Vec<ImportFileItem>,
) -> AppResult<ImportBatchResult> {
    if files.is_empty() {
        return Err(AppError::Validation("请至少选择一个待导入文献文件".into()));
    }

    // Ensure target project exists before heavy file parsing
    let pid_check = project_id.clone();
    state
        .db
        .run(move |conn| projects::get_project_summary(conn, &pid_check))
        .await?;

    // Parse all files in spawn_blocking so UI thread is never blocked
    let (all_candidates, file_summaries, top_warnings) = tokio::task::spawn_blocking(move || {
        let mut combined = Vec::new();
        let mut summaries = Vec::with_capacity(files.len());
        let mut warnings = Vec::new();

        for item in files {
            let file_name = std::path::Path::new(&item.path)
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or(&item.path)
                .to_string();

            match importers::parse_local_file(&item.path, &item.source_type) {
                Ok((records, mut file_warns)) => {
                    let count = records.len();
                    if count == 0 {
                        file_warns.push("未解析到任何有效文献记录，请确认来源格式选择是否正确".into());
                    }
                    let resolved_type = records
                        .first()
                        .map(|r| r.source_type.clone())
                        .unwrap_or_else(|| item.source_type.clone());
                    combined.extend(records);
                    for w in &file_warns {
                        warnings.push(format!("{file_name}: {w}"));
                    }
                    summaries.push(FileImportSummary {
                        path: item.path,
                        file_name,
                        source_type: resolved_type,
                        parsed_count: count,
                        warnings: file_warns,
                    });
                }
                Err(err) => {
                    let msg = err.to_string();
                    warnings.push(format!("{file_name}: {msg}"));
                    summaries.push(FileImportSummary {
                        path: item.path,
                        file_name,
                        source_type: item.source_type,
                        parsed_count: 0,
                        warnings: vec![msg],
                    });
                }
            }
        }

        (combined, summaries, warnings)
    })
    .await
    .map_err(|err| AppError::Internal(format!("解析导入文件任务异常：{err}")))?;

    if all_candidates.is_empty() {
        return Ok(ImportBatchResult {
            project_id,
            total_parsed: 0,
            inserted_new: 0,
            deduplicated_merged: 0,
            reused_cache: 0,
            files: file_summaries,
            warnings: top_warnings,
        });
    }

    let pid_ingest = project_id.clone();
    let stats = state
        .db
        .run(move |conn| {
            let s = ingest_papers_batch(conn, &pid_ingest, all_candidates)?;
            projects::mark_project_source_mode_after_ingest(conn, &pid_ingest, "local_import")?;
            Ok(s)
        })
        .await?;

    Ok(ImportBatchResult {
        project_id,
        total_parsed: stats.total_parsed,
        inserted_new: stats.inserted_new,
        deduplicated_merged: stats.deduplicated_merged,
        reused_cache: stats.reused_cache,
        files: file_summaries,
        warnings: top_warnings,
    })
}
