pub mod clients;
pub mod parsing;

use std::collections::{BTreeMap, HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

use rand::Rng;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::json;
use tauri::{AppHandle, Emitter};
use tokio::sync::Semaphore;
use tokio_util::sync::CancellationToken;

use crate::batch::clients::{ChatCompletionRequest, LlmCallError, LlmChatClient};
use crate::batch::parsing::{
    build_paper_analysis_input_with_translation, estimate_cost, estimate_tokens,
    extract_translation_fields, parse_three_tier_json, PaperInputFields,
};
use crate::db::{new_id, now_ms, repo, Database};
use crate::easyscholar::{
    count_uncached_project_journals, refresh_project_journal_metrics_with_progress,
    EasyScholarClient, EasyScholarRateLimiter,
};
use crate::error::{AppError, AppResult};
use crate::llm::presets::{lookup_siliconflow_pricing, preset_requires_api_key};
use crate::models::{
    AnalysisDetailDto, BatchAnalysisOptions, BatchLogEntry, BatchPreparationSummary,
    BatchProgressSnapshot, BatchReadinessCheck, FailureReasonCount, ModelPricing,
};
use crate::projects;
use crate::templates::{self, build_system_prompt_with_options};

pub const BATCH_PROGRESS_EVENT: &str = "batch://progress";
pub const BATCH_LOG_EVENT: &str = "batch://log";
pub const BATCH_STATE_EVENT: &str = "batch://state";
pub const APP_CLOSE_WHILE_RUNNING_EVENT: &str = "app://close-requested-while-running";

const MAX_RETRIES: u32 = 3;
const MAX_LOGS_RETAINED: usize = 200;

#[derive(Debug, Clone)]
pub enum BatchTargetMode {
    PendingOnly,
    RetryFailed { include_unknown_billed: bool },
    ForceSinglePaper(String),
}

pub trait BatchEventSink: Send + Sync {
    fn emit_progress(&self, snapshot: &BatchProgressSnapshot);
    fn emit_log(&self, project_id: &str, entry: &BatchLogEntry);
    fn emit_state(&self, snapshot: &BatchProgressSnapshot);
}

#[derive(Clone)]
pub struct TauriBatchEventSink {
    app: AppHandle,
}

impl TauriBatchEventSink {
    pub fn new(app: AppHandle) -> Self {
        Self { app }
    }
}

impl BatchEventSink for TauriBatchEventSink {
    fn emit_progress(&self, snapshot: &BatchProgressSnapshot) {
        let _ = self.app.emit(BATCH_PROGRESS_EVENT, snapshot);
    }

    fn emit_log(&self, project_id: &str, entry: &BatchLogEntry) {
        let _ = self.app.emit(
            BATCH_LOG_EVENT,
            json!({ "projectId": project_id, "entry": entry }),
        );
    }

    fn emit_state(&self, snapshot: &BatchProgressSnapshot) {
        let _ = self.app.emit(BATCH_STATE_EVENT, snapshot);
    }
}

#[derive(Default)]
pub struct NoopBatchEventSink;

impl BatchEventSink for NoopBatchEventSink {
    fn emit_progress(&self, _snapshot: &BatchProgressSnapshot) {}
    fn emit_log(&self, _project_id: &str, _entry: &BatchLogEntry) {}
    fn emit_state(&self, _snapshot: &BatchProgressSnapshot) {}
}

struct ActiveRunHandle {
    token: CancellationToken,
    pause_reason: Arc<Mutex<Option<String>>>,
}

#[derive(Clone, Default)]
pub struct BatchRuntimeRegistry {
    active_runs: Arc<Mutex<HashMap<String, ActiveRunHandle>>>,
    snapshots: Arc<Mutex<HashMap<String, BatchProgressSnapshot>>>,
    logs: Arc<Mutex<HashMap<String, VecDeque<BatchLogEntry>>>>,
    /// H6: Tracks failure reasons from reruns whose old succeeded `active_analysis_id` was preserved.
    preserved_failures: Arc<Mutex<HashMap<String, HashMap<String, usize>>>>,
}

impl BatchRuntimeRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn has_active_runs(&self) -> bool {
        self.active_runs
            .lock()
            .map(|g| !g.is_empty())
            .unwrap_or(false)
    }

    pub fn active_project_ids(&self) -> Vec<String> {
        self.active_runs
            .lock()
            .map(|g| g.keys().cloned().collect())
            .unwrap_or_default()
    }

    pub fn clear_preserved_failures(&self, project_id: &str) {
        if let Ok(mut guard) = self.preserved_failures.lock() {
            guard.remove(project_id);
        }
    }

    pub fn record_preserved_failure(&self, project_id: &str, reason: impl Into<String>) {
        let trimmed = reason.into();
        let key = if trimmed.trim().is_empty() {
            "未知失败原因".to_string()
        } else {
            trimmed.trim().chars().take(80).collect::<String>()
        };
        if let Ok(mut guard) = self.preserved_failures.lock() {
            let map = guard.entry(project_id.to_string()).or_default();
            *map.entry(key).or_insert(0) += 1;
        }
    }

    pub fn get_preserved_failures(&self, project_id: &str) -> HashMap<String, usize> {
        self.preserved_failures
            .lock()
            .ok()
            .and_then(|g| g.get(project_id).cloned())
            .unwrap_or_default()
    }

    pub fn register_run(&self, project_id: &str) -> AppResult<(CancellationToken, Arc<Mutex<Option<String>>>)> {
        let mut guard = self
            .active_runs
            .lock()
            .map_err(|_| AppError::Internal("批量运行注册表锁已损坏".into()))?;
        if guard.contains_key(project_id) {
            return Err(AppError::Validation("该项目已有正在运行的批量分析任务".into()));
        }
        let token = CancellationToken::new();
        let reason = Arc::new(Mutex::new(None));
        guard.insert(
            project_id.to_string(),
            ActiveRunHandle {
                token: token.clone(),
                pause_reason: Arc::clone(&reason),
            },
        );
        Ok((token, reason))
    }

    pub fn unregister_run(&self, project_id: &str) {
        if let Ok(mut guard) = self.active_runs.lock() {
            guard.remove(project_id);
        }
    }

    pub fn pause_project(&self, project_id: &str, reason: &str) -> bool {
        if let Ok(guard) = self.active_runs.lock() {
            if let Some(handle) = guard.get(project_id) {
                if let Ok(mut r) = handle.pause_reason.lock() {
                    *r = Some(reason.to_string());
                }
                handle.token.cancel();
                return true;
            }
        }
        false
    }

    pub fn pause_all_active(&self, reason: &str) -> Vec<String> {
        let mut paused_ids = Vec::new();
        if let Ok(guard) = self.active_runs.lock() {
            for (pid, handle) in guard.iter() {
                if let Ok(mut r) = handle.pause_reason.lock() {
                    *r = Some(reason.to_string());
                }
                handle.token.cancel();
                paused_ids.push(pid.clone());
            }
        }
        paused_ids
    }

    pub fn update_snapshot(&self, snapshot: BatchProgressSnapshot) {
        if let Ok(mut guard) = self.snapshots.lock() {
            guard.insert(snapshot.project_id.clone(), snapshot);
        }
    }

    pub fn push_log(&self, project_id: &str, level: &str, stage: &str, message: impl Into<String>) -> BatchLogEntry {
        let entry = BatchLogEntry {
            timestamp: now_ms(),
            level: level.to_string(),
            stage: stage.to_string(),
            message: message.into(),
        };
        if let Ok(mut guard) = self.logs.lock() {
            let deque = guard.entry(project_id.to_string()).or_default();
            if deque.len() >= MAX_LOGS_RETAINED {
                deque.pop_front();
            }
            deque.push_back(entry.clone());
        }
        entry
    }

    pub fn get_logs(&self, project_id: &str) -> Vec<BatchLogEntry> {
        self.logs
            .lock()
            .ok()
            .and_then(|g| g.get(project_id).map(|d| d.iter().cloned().collect()))
            .unwrap_or_default()
    }

    pub fn get_snapshot(&self, project_id: &str) -> Option<BatchProgressSnapshot> {
        let mut snap = self.snapshots.lock().ok()?.get(project_id).cloned()?;
        snap.logs = self.get_logs(project_id);
        Some(snap)
    }
}

/// Startup recovery: marks interrupted `running` projects as `paused` (`app_restarted`)
/// and any in-flight `analysis_results.status = 'running'` as `unknown_billed`.
/// Never auto-resumes requests to prevent silent double-billing.
pub fn recover_interrupted_batch_runs(conn: &mut Connection) -> AppResult<(usize, usize)> {
    let now = now_ms();
    let tx = conn.transaction()?;

    let recovered_analyses = tx.execute(
        r#"
        UPDATE analysis_results
        SET status = 'unknown_billed',
            error_code = 'APP_RESTARTED',
            error_message = '进程中断时请求可能已发出并计费，请手动确认是否重跑',
            updated_at = ?1
        WHERE status = 'running' AND deleted_at IS NULL
        "#,
        params![now],
    )?;

    let recovered_projects = tx.execute(
        r#"
        UPDATE projects
        SET status = 'paused',
            pause_reason = 'app_restarted',
            updated_at = ?1
        WHERE status = 'running' AND deleted_at IS NULL
        "#,
        params![now],
    )?;

    tx.commit()?;

    if recovered_projects > 0 || recovered_analyses > 0 {
        log::warn!(
            "Recovered {} interrupted batch project(s) -> paused, {} in-flight analysis row(s) -> unknown_billed",
            recovered_projects,
            recovered_analyses
        );
    }

    Ok((recovered_projects, recovered_analyses))
}

/// Cross-platform sleep/lid-close watchdog: compares wall-clock delta and monotonic
/// clock delta every 5 seconds. A jump > 20s on either clock (handles Windows QPC
/// advancing during sleep as well as macOS/Linux monotonic clock pausing) or
/// wall - mono > 15s indicates system sleep/hibernation, safely pausing all active runs.
pub fn is_sleep_jump(wall_delta_secs: f64, mono_delta_secs: f64) -> bool {
    wall_delta_secs > 20.0
        || mono_delta_secs > 20.0
        || (wall_delta_secs - mono_delta_secs) > 15.0
}

pub fn spawn_sleep_watchdog(
    runtime: BatchRuntimeRegistry,
    db: Database,
    sink: Arc<dyn BatchEventSink>,
) {
    tauri::async_runtime::spawn(async move {
        let mut last_mono = Instant::now();
        let mut last_wall = SystemTime::now();

        loop {
            tokio::time::sleep(Duration::from_secs(5)).await;
            let now_mono = Instant::now();
            let now_wall = SystemTime::now();

            let mono_delta = now_mono.duration_since(last_mono).as_secs_f64();
            let wall_delta = now_wall
                .duration_since(last_wall)
                .map(|d| d.as_secs_f64())
                .unwrap_or(mono_delta);

            last_mono = now_mono;
            last_wall = now_wall;

            if is_sleep_jump(wall_delta, mono_delta) && runtime.has_active_runs() {
                let paused_ids = runtime.pause_all_active("system_sleep");
                for pid in paused_ids {
                    let entry = runtime.push_log(
                        &pid,
                        "warn",
                        "system",
                        "检测到系统休眠或合盖，批量任务已自动安全暂停；点击「一键继续」仅续跑未完成篇目",
                    );
                    sink.emit_log(&pid, &entry);

                    let pid_db = pid.clone();
                    let _ = db
                        .run(move |conn| {
                            conn.execute(
                                "UPDATE projects SET status = 'paused', pause_reason = 'system_sleep', updated_at = ?2 WHERE id = ?1",
                                params![pid_db, now_ms()],
                            )?;
                            Ok(())
                        })
                        .await;

                    if let Some(mut snap) = runtime.get_snapshot(&pid) {
                        snap.status = "paused".into();
                        snap.pause_reason = Some("system_sleep".into());
                        runtime.update_snapshot(snap.clone());
                        sink.emit_state(&snap);
                    }
                }
            }
        }
    });
}

fn find_cross_project_succeeded_analysis(
    conn: &Connection,
    paper_id: &str,
    template_id: &str,
    template_version: i64,
) -> AppResult<Option<(String, bool)>> {
    repo::find_reusable_ai_analysis(conn, paper_id, template_id, template_version)
}

fn is_real_ai_succeeded(status: Option<&str>, provider_id: Option<&str>, model_id: Option<&str>) -> bool {
    status == Some("succeeded")
        && provider_id != Some("manual")
        && model_id != Some("manual")
}

/// H6: Checks whether `project_papers.active_analysis_id` currently points to a real succeeded AI
/// analysis row, so rerun failures/timeouts/pauses NEVER overwrite it.
fn has_active_succeeded_ai_analysis(conn: &Connection, project_paper_id: &str) -> AppResult<bool> {
    let row: Option<(String, Option<String>, String)> = conn
        .query_row(
            r#"
            SELECT ar.status, ar.provider_id, ar.model_id
            FROM project_papers pp
            INNER JOIN analysis_results ar ON ar.id = pp.active_analysis_id AND ar.deleted_at IS NULL
            WHERE pp.id = ?1 AND pp.deleted_at IS NULL
            "#,
            params![project_paper_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    Ok(row.is_some_and(|(s, p, m)| is_real_ai_succeeded(Some(&s), p.as_deref(), Some(&m))))
}

pub fn prepare_batch_analysis(
    conn: &Connection,
    project_id: &str,
    has_batch_provider_key: bool,
    has_easyscholar_key: bool,
    options: &BatchAnalysisOptions,
) -> AppResult<BatchPreparationSummary> {
    let settings = repo::load_app_settings(conn, false, has_easyscholar_key)?;
    let project = projects::get_project_summary(conn, project_id)?;

    let mut checks = Vec::new();

    // Check 1: Template (M6: allow reading frozen soft-deleted template snapshot)
    let template = match &project.template_id {
        Some(tid) => templates::get_template_including_deleted(conn, tid).ok(),
        None => None,
    };
    checks.push(BatchReadinessCheck {
        key: "template".into(),
        label: "分析模板".into(),
        ok: template.is_some(),
        detail: template
            .as_ref()
            .map(|t| {
                let deleted_tag = if t.is_deleted { " · 已删除只读快照" } else { "" };
                format!("{} (v{}) · {} 个字段{}", t.name, t.version, t.fields.len(), deleted_tag)
            })
            .unwrap_or_else(|| "尚未绑定有效的结构化提取模板".into()),
    });

    // Check 2: Batch analysis model slot + provider enabled + key (M13)
    let (provider_rec, model_id) = match &settings.batch_analysis_slot {
        Some(slot) => (
            repo::get_provider(conn, &slot.provider_id)?,
            Some(slot.model_id.clone()),
        ),
        None => (None, None),
    };

    let provider_enabled = provider_rec.as_ref().is_some_and(|p| p.is_enabled);
    let model_ready = provider_enabled && model_id.as_deref().is_some_and(|m| !m.is_empty());
    let key_ready = match &provider_rec {
        Some(p) if p.is_enabled => {
            !preset_requires_api_key(&p.preset, &p.base_url) || has_batch_provider_key
        }
        _ => false,
    };

    checks.push(BatchReadinessCheck {
        key: "model_slot".into(),
        label: "批量分析模型槽位".into(),
        ok: model_ready,
        detail: match (&provider_rec, &model_id) {
            (Some(p), _) if !p.is_enabled => {
                format!("接入商「{}」已停用，请先启用或切换批量分析模型槽位", p.name)
            }
            (Some(p), Some(m)) if !m.is_empty() => format!("{} / {}", p.name, m),
            _ => "尚未在「设置 → 双模型槽位」中指定批量文献分析模型".into(),
        },
    });
    checks.push(BatchReadinessCheck {
        key: "provider_key".into(),
        label: "接入商密钥".into(),
        ok: key_ready,
        detail: match &provider_rec {
            Some(p) if !p.is_enabled => format!("接入商「{}」当前已停用", p.name),
            _ if key_ready => "密钥已就绪（或本机免 Key）".into(),
            _ => "批量分析槽位对应接入商未配置 API Key".into(),
        },
    });
    checks.push(BatchReadinessCheck {
        key: "easyscholar".into(),
        label: "EasyScholar 期刊指标（可选）".into(),
        ok: has_easyscholar_key || project.selected_metrics.is_empty(),
        detail: if has_easyscholar_key {
            format!("已配置 Key · 已选 {} 项指标", project.selected_metrics.len())
        } else {
            "未配置 Key（阶段一将自动跳过，仅复用本地已有缓存，不影响 AI 分析）".into()
        },
    });

    let include_translation = options
        .include_translation
        .unwrap_or(project.include_translation);
    let rerun_missing_translation =
        include_translation && options.rerun_missing_translation.unwrap_or(false);

    // Scan project papers for status breakdown & token estimation
    let mut stmt = conn.prepare(
        r#"
        SELECT
            pa.id,
            pa.title,
            pa.authors_json,
            pa.journal_full,
            pa.journal_abbr,
            pa.publication_year,
            pa.keywords_json,
            pa.doi,
            pa.abstract_text,
            pp.active_analysis_id,
            pp.reused_from_cache,
            ar.status,
            ar.template_id,
            ar.template_version,
            ar.title_zh,
            ar.abstract_zh,
            ar.edited_title_zh,
            ar.edited_abstract_zh,
            ar.project_id,
            ar.provider_id,
            ar.model_id
        FROM project_papers pp
        INNER JOIN papers pa ON pa.id = pp.paper_id AND pa.deleted_at IS NULL
        LEFT JOIN analysis_results ar ON ar.id = pp.active_analysis_id AND ar.deleted_at IS NULL
        WHERE pp.project_id = ?1 AND pp.deleted_at IS NULL
        "#,
    )?;

    let system_prompt_tokens = template
        .as_ref()
        .map(|t| {
            let (sys, _) = build_system_prompt_with_options(
                &t.name,
                t.version,
                &t.output_language,
                &t.fields,
                t.custom_instructions.as_deref(),
                include_translation,
            );
            estimate_tokens(&sys)
        })
        .unwrap_or(350);

    let mut total_papers = 0usize;
    let mut already_succeeded = 0usize;
    let mut cross_project_cache_hits = 0usize;
    let mut unknown_billed_skipped = 0usize;
    let mut pending_to_run = 0usize;
    let mut missing_translation_count = 0usize;
    let mut estimated_prompt_tokens = 0u64;
    let mut estimated_completion_tokens = 0u64;

    let rows = stmt.query_map(params![project_id], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, Option<String>>(3)?,
            r.get::<_, Option<String>>(4)?,
            r.get::<_, Option<i64>>(5)?,
            r.get::<_, String>(6)?,
            r.get::<_, Option<String>>(7)?,
            r.get::<_, Option<String>>(8)?,
            r.get::<_, Option<String>>(9)?,
            r.get::<_, i64>(10)? != 0,
            r.get::<_, Option<String>>(11)?,
            r.get::<_, Option<String>>(12)?,
            r.get::<_, Option<i64>>(13)?,
            r.get::<_, Option<String>>(14)?,
            r.get::<_, Option<String>>(15)?,
            r.get::<_, Option<String>>(16)?,
            r.get::<_, Option<String>>(17)?,
            r.get::<_, Option<String>>(18)?,
            r.get::<_, Option<String>>(19)?,
            r.get::<_, Option<String>>(20)?,
        ))
    })?;

    for row in rows {
        let (
            paper_id,
            title,
            authors_json,
            j_full,
            j_abbr,
            pub_year,
            kw_json,
            doi,
            abs_text,
            _active_id,
            reused_flag,
            ar_status,
            ar_tpl_id,
            ar_tpl_ver,
            ar_title_zh,
            ar_abstract_zh,
            ar_edited_title_zh,
            ar_edited_abstract_zh,
            ar_project_id,
            ar_provider_id,
            ar_model_id,
        ) = row?;

        total_papers += 1;

        let same_template = template.as_ref().is_some_and(|t| {
            ar_tpl_id.as_deref() == Some(t.id.as_str()) && ar_tpl_ver == Some(t.version)
        });
        let is_ai_succeeded = is_real_ai_succeeded(
            ar_status.as_deref(),
            ar_provider_id.as_deref(),
            ar_model_id.as_deref(),
        );
        let is_owned_by_project = !reused_flag && ar_project_id.as_deref() == Some(project_id);

        // H6 + H2: Consider project-owned manual translations when checking missing translations,
        // while never reading foreign projects' private edited translations.
        let has_existing_translation =
            ar_title_zh.as_deref().is_some_and(|s| !s.trim().is_empty())
                || ar_abstract_zh.as_deref().is_some_and(|s| !s.trim().is_empty())
                || (is_owned_by_project
                    && (ar_edited_title_zh.as_deref().is_some_and(|s| !s.trim().is_empty())
                        || ar_edited_abstract_zh
                            .as_deref()
                            .is_some_and(|s| !s.trim().is_empty())));

        if same_template && is_ai_succeeded {
            if !has_existing_translation {
                missing_translation_count += 1;
            }
            if !(rerun_missing_translation && !has_existing_translation) {
                if reused_flag {
                    cross_project_cache_hits += 1;
                } else {
                    already_succeeded += 1;
                }
                continue;
            }
        }

        if same_template && ar_status.as_deref() == Some("unknown_billed") {
            unknown_billed_skipped += 1;
            continue;
        }

        // Check if another project already has a succeeded AI analysis for this (paper, template, version)
        if !(same_template && is_ai_succeeded) {
            if let Some(t) = &template {
                if let Some((_, cache_has_trans)) =
                    find_cross_project_succeeded_analysis(conn, &paper_id, &t.id, t.version)?
                {
                    // If user already manually translated on a `manual_only` row, count translation as present
                    let effective_has_trans = cache_has_trans
                        || (is_owned_by_project
                            && (ar_edited_title_zh.as_deref().is_some_and(|s| !s.trim().is_empty())
                                || ar_edited_abstract_zh
                                    .as_deref()
                                    .is_some_and(|s| !s.trim().is_empty())));
                    if !effective_has_trans {
                        missing_translation_count += 1;
                    }
                    if !(rerun_missing_translation && !effective_has_trans) {
                        cross_project_cache_hits += 1;
                        continue;
                    }
                }
            }
        }

        pending_to_run += 1;
        let authors: Vec<String> = serde_json::from_str(&authors_json).unwrap_or_default();
        let keywords: Vec<String> = serde_json::from_str(&kw_json).unwrap_or_default();
        let journal = j_full.as_deref().or(j_abbr.as_deref());
        let user_tokens = build_paper_analysis_input_with_translation(
            &PaperInputFields {
                title: &title,
                authors: &authors,
                journal,
                publication_year: pub_year,
                keywords: &keywords,
                doi: doi.as_deref(),
                abstract_text: abs_text.as_deref(),
            },
            include_translation,
        )
        .map(|(txt, _)| estimate_tokens(&txt))
        .unwrap_or(100);

        estimated_prompt_tokens += system_prompt_tokens + user_tokens;
        let translation_output_tokens = if include_translation {
            let title_tok = estimate_tokens(&title);
            let abs_tok = abs_text
                .as_deref()
                .map(estimate_tokens)
                .unwrap_or(0);
            (((title_tok + abs_tok) as f64) * 1.25).ceil() as u64
        } else {
            0
        };
        estimated_completion_tokens += 450 + translation_output_tokens;
    }

    let pricing = resolve_model_pricing(provider_rec.as_ref(), model_id.as_deref());
    let estimated_cost = estimate_cost(
        pricing.as_ref(),
        estimated_prompt_tokens,
        estimated_completion_tokens,
    );
    let cost_currency = pricing.as_ref().map(|p| p.currency.clone());

    let uncached_unique_journals = count_uncached_project_journals(conn, project_id)?;

    let can_start = template.is_some() && model_ready && key_ready && total_papers > 0;

    Ok(BatchPreparationSummary {
        project_id: project_id.to_string(),
        total_papers,
        already_succeeded,
        cross_project_cache_hits,
        unknown_billed_skipped,
        pending_to_run,
        uncached_unique_journals,
        estimated_prompt_tokens,
        estimated_completion_tokens,
        estimated_cost,
        cost_currency,
        model_provider_name: provider_rec.map(|p| p.name),
        model_id,
        template_id: template.as_ref().map(|t| t.id.clone()),
        template_name: template.as_ref().map(|t| t.name.clone()),
        template_version: template.as_ref().map(|t| t.version),
        default_concurrency: options
            .concurrency
            .unwrap_or(settings.default_concurrency)
            .clamp(1, 10),
        default_timeout_secs: options
            .timeout_secs
            .unwrap_or(settings.default_timeout_secs)
            .clamp(15, 600),
        has_easyscholar_key,
        selected_metrics_count: project.selected_metrics.len(),
        include_translation,
        missing_translation_count,
        can_start,
        checks,
    })
}

fn resolve_model_pricing(
    provider: Option<&crate::models::ProviderRecord>,
    model_id: Option<&str>,
) -> Option<ModelPricing> {
    let model = model_id?.trim();
    if model.is_empty() {
        return None;
    }
    if let Some(p) = provider {
        if let Some(found) = p
            .model_pricing
            .get(model)
            .or_else(|| p.model_pricing.get(&model.to_ascii_lowercase()))
        {
            return Some(found.clone());
        }
        if p.preset == "siliconflow" {
            return lookup_siliconflow_pricing(model);
        }
    }
    None
}

#[derive(Debug, Clone)]
struct QueuedPaperRow {
    project_paper_id: String,
    paper_id: String,
    title: String,
    authors: Vec<String>,
    journal: Option<String>,
    publication_year: Option<i64>,
    keywords: Vec<String>,
    doi: Option<String>,
    abstract_text: Option<String>,
}

pub struct BatchRunConfig {
    pub project_id: String,
    pub mode: BatchTargetMode,
    pub concurrency: u32,
    pub timeout_secs: u64,
    pub include_easyscholar: bool,
    pub disable_thinking: bool,
    pub include_translation: bool,
    pub rerun_missing_translation: bool,
    pub provider_id: String,
    pub provider_preset: String,
    pub base_url: String,
    pub api_key: Option<String>,
    pub model_id: String,
    pub model_pricing: Option<ModelPricing>,
    pub easyscholar_key: Option<String>,
    pub base_backoff_ms: u64,
}

/// Core testable two-stage concurrent batch analysis pipeline.
#[allow(clippy::too_many_arguments)]
pub async fn execute_batch_pipeline(
    db: Database,
    runtime: BatchRuntimeRegistry,
    llm_client: Arc<dyn LlmChatClient>,
    easyscholar_client: Arc<dyn EasyScholarClient>,
    easyscholar_limiter: EasyScholarRateLimiter,
    sink: Arc<dyn BatchEventSink>,
    config: BatchRunConfig,
) -> AppResult<BatchProgressSnapshot> {
    let project_id = config.project_id.clone();
    let (token, pause_reason_slot) = runtime.register_run(&project_id)?;

    execute_batch_pipeline_registered(
        db,
        runtime,
        llm_client,
        easyscholar_client,
        easyscholar_limiter,
        sink,
        config,
        token,
        pause_reason_slot,
    )
    .await
}

/// Runs the batch pipeline using a pre-registered `(token, pause_reason_slot)` so IPC callers can
/// enforce mutual exclusion and validate prerequisites synchronously before spawning.
#[allow(clippy::too_many_arguments)]
pub async fn execute_batch_pipeline_registered(
    db: Database,
    runtime: BatchRuntimeRegistry,
    llm_client: Arc<dyn LlmChatClient>,
    easyscholar_client: Arc<dyn EasyScholarClient>,
    easyscholar_limiter: EasyScholarRateLimiter,
    sink: Arc<dyn BatchEventSink>,
    config: BatchRunConfig,
    token: CancellationToken,
    pause_reason_slot: Arc<Mutex<Option<String>>>,
) -> AppResult<BatchProgressSnapshot> {
    let project_id = config.project_id.clone();

    let res = execute_batch_pipeline_inner(
        &db,
        &runtime,
        llm_client,
        easyscholar_client,
        easyscholar_limiter,
        sink,
        config,
        token,
        pause_reason_slot,
    )
    .await;

    runtime.unregister_run(&project_id);
    res
}

#[allow(clippy::too_many_arguments)]
async fn execute_batch_pipeline_inner(
    db: &Database,
    runtime: &BatchRuntimeRegistry,
    llm_client: Arc<dyn LlmChatClient>,
    easyscholar_client: Arc<dyn EasyScholarClient>,
    easyscholar_limiter: EasyScholarRateLimiter,
    sink: Arc<dyn BatchEventSink>,
    config: BatchRunConfig,
    token: CancellationToken,
    pause_reason_slot: Arc<Mutex<Option<String>>>,
) -> AppResult<BatchProgressSnapshot> {
    let project_id = config.project_id.clone();
    runtime.clear_preserved_failures(&project_id);

    // Load project + bound template (M6: allow frozen soft-deleted template snapshot)
    let pid_load = project_id.clone();
    let (project, template) = db
        .run(move |conn| {
            let proj = projects::get_project_summary(conn, &pid_load)?;
            let tid = proj
                .template_id
                .as_deref()
                .ok_or_else(|| AppError::Validation("该项目尚未绑定分析模板".into()))?;
            let tpl = templates::get_template_including_deleted(conn, tid)?;
            Ok((proj, tpl))
        })
        .await?;

    // Mark project running & remember per-project translation preference
    {
        let pid_start = project_id.clone();
        let inc_trans = config.include_translation;
        let persist_toggle = !matches!(config.mode, BatchTargetMode::ForceSinglePaper(_));
        db.run(move |conn| {
            if persist_toggle {
                conn.execute(
                    "UPDATE projects SET status = 'running', pause_reason = NULL, include_translation = ?2, updated_at = ?3 WHERE id = ?1",
                    params![pid_start, i64::from(inc_trans), now_ms()],
                )?;
            } else {
                conn.execute(
                    "UPDATE projects SET status = 'running', pause_reason = NULL, updated_at = ?2 WHERE id = ?1",
                    params![pid_start, now_ms()],
                )?;
            }
            Ok(())
        })
        .await?;
    }

    let mut snapshot = build_db_snapshot(db, runtime, &project_id).await?;
    snapshot.status = "running".into();
    snapshot.active_stage = "metrics".into();
    runtime.update_snapshot(snapshot.clone());
    sink.emit_state(&snapshot);

    // ── Stage 1: EasyScholar Journal Metrics (optional, non-blocking) ──────
    let run_stage1 = config.include_easyscholar && !matches!(config.mode, BatchTargetMode::ForceSinglePaper(_));
    if run_stage1 && !token.is_cancelled() {
        let es_key_opt = config
            .easyscholar_key
            .as_deref()
            .map(str::trim)
            .filter(|k| !k.is_empty());

        if es_key_opt.is_none() {
            snapshot.metrics_skipped = true;
            let entry = runtime.push_log(
                &project_id,
                "info",
                "metrics",
                "未配置 EasyScholar Key，跳过在线期刊指标查询（保留本地已有缓存）",
            );
            sink.emit_log(&project_id, &entry);
        } else {
            let entry = runtime.push_log(
                &project_id,
                "info",
                "metrics",
                "阶段一：正在按去重期刊查询 EasyScholar 指标（≤2 req/s，1 年本地缓存）…",
            );
            sink.emit_log(&project_id, &entry);

            // M2: Push real-time progress after EVERY journal (cache hit or API fetch)
            let snap_base = Arc::new(Mutex::new(snapshot.clone()));
            let rt_cb = runtime.clone();
            let sink_cb = Arc::clone(&sink);
            let snap_cb = Arc::clone(&snap_base);
            let progress_cb = move |p: crate::easyscholar::JournalMetricsProgressUpdate| {
                if let Ok(mut s) = snap_cb.lock() {
                    s.status = "running".into();
                    s.active_stage = "metrics".into();
                    s.metrics_total = p.total_unique_journals;
                    s.metrics_done = p.processed;
                    s.current_paper_title = Some(format!("期刊指标：{}", p.current_journal));
                    s.logs = rt_cb.get_logs(&s.project_id);
                    rt_cb.update_snapshot(s.clone());
                    sink_cb.emit_progress(&s);
                }
            };

            match refresh_project_journal_metrics_with_progress(
                db,
                easyscholar_client.as_ref(),
                &easyscholar_limiter,
                &project_id,
                es_key_opt,
                false,
                Some(&token),
                Some(&progress_cb),
            )
            .await
            {
                Ok(m_res) => {
                    snapshot.metrics_total = m_res.total_unique_journals;
                    snapshot.metrics_done =
                        m_res.cache_hits + m_res.fetched_from_api + m_res.failed_or_missing;
                    snapshot.current_paper_title = None;
                    let entry = runtime.push_log(
                        &project_id,
                        "info",
                        "metrics",
                        format!(
                            "阶段一完成：唯一期刊 {} 种，缓存命中 {}，新查询 {}，未命中 {}",
                            m_res.total_unique_journals,
                            m_res.cache_hits,
                            m_res.fetched_from_api,
                            m_res.failed_or_missing
                        ),
                    );
                    sink.emit_log(&project_id, &entry);
                }
                Err(err) => {
                    let entry = runtime.push_log(
                        &project_id,
                        "warn",
                        "metrics",
                        format!("阶段一期刊指标查询异常（不影响阶段二 AI 分析）：{err}"),
                    );
                    sink.emit_log(&project_id, &entry);
                }
            }
        }
        runtime.update_snapshot(snapshot.clone());
        sink.emit_progress(&snapshot);
    } else {
        snapshot.metrics_skipped = true;
    }

    // M2: Immediately intercept cancellation after Stage 1 so paused tasks NEVER proceed into Stage 2
    // or mistakenly transition to `completed`!
    if token.is_cancelled() {
        let final_pause_reason = pause_reason_slot
            .lock()
            .ok()
            .and_then(|g| g.clone())
            .unwrap_or_else(|| "user_paused".to_string());
        let pid_pause = project_id.clone();
        let pr_db = final_pause_reason.clone();
        db.run(move |conn| {
            conn.execute(
                "UPDATE projects SET status = 'paused', pause_reason = ?2, updated_at = ?3 WHERE id = ?1",
                params![pid_pause, pr_db, now_ms()],
            )?;
            Ok(())
        })
        .await?;
        let entry = runtime.push_log(
            &project_id,
            "warn",
            "metrics",
            format!("阶段一已暂停（原因：{final_pause_reason}），已中止进入阶段二 AI 分析"),
        );
        sink.emit_log(&project_id, &entry);
        let mut final_snap = build_db_snapshot(db, runtime, &project_id).await?;
        final_snap.status = "paused".into();
        final_snap.pause_reason = Some(final_pause_reason);
        final_snap.active_stage = "idle".into();
        final_snap.current_paper_title = None;
        final_snap.logs = runtime.get_logs(&project_id);
        runtime.update_snapshot(final_snap.clone());
        sink.emit_state(&final_snap);
        return Ok(final_snap);
    }

    // ── Stage 2: Cross-project cache binding & target queue selection ──────
    let pid_queue = project_id.clone();
    let tpl_id = template.id.clone();
    let tpl_ver = template.version;
    let mode_clone = config.mode.clone();
    let rerun_missing_trans = config.include_translation && config.rerun_missing_translation;

    let (queue, newly_cached_count) = db
        .run(move |conn| {
            select_and_bind_target_queue(
                conn,
                &pid_queue,
                &tpl_id,
                tpl_ver,
                &mode_clone,
                rerun_missing_trans,
            )
        })
        .await?;

    if newly_cached_count > 0 {
        let entry = runtime.push_log(
            &project_id,
            "info",
            "analysis",
            format!("跨项目同模板缓存命中 {newly_cached_count} 篇，已自动免跑（零耗费）"),
        );
        sink.emit_log(&project_id, &entry);
    }

    let queue_len = queue.len();
    snapshot = build_db_snapshot(db, runtime, &project_id).await?;
    snapshot.status = "running".into();
    snapshot.active_stage = "analysis".into();
    snapshot.analysis_total = queue_len;
    snapshot.analysis_done = 0;
    snapshot.run_queue_total = queue_len;
    snapshot.run_queue_done = 0;
    runtime.update_snapshot(snapshot.clone());
    sink.emit_progress(&snapshot);

    if queue.is_empty() {
        let pid_idle = project_id.clone();
        db.run(move |conn| {
            conn.execute(
                "UPDATE projects SET status = 'completed', pause_reason = NULL, updated_at = ?2 WHERE id = ?1",
                params![pid_idle, now_ms()],
            )?;
            Ok(())
        })
        .await?;
        let entry = runtime.push_log(
            &project_id,
            "info",
            "analysis",
            "所有待分析文献已完成或命中缓存，无需调用模型",
        );
        sink.emit_log(&project_id, &entry);
        let mut final_snap = build_db_snapshot(db, runtime, &project_id).await?;
        final_snap.status = "completed".into();
        final_snap.active_stage = "idle".into();
        runtime.update_snapshot(final_snap.clone());
        sink.emit_state(&final_snap);
        return Ok(final_snap);
    }

    let (system_prompt, _) = build_system_prompt_with_options(
        &template.name,
        template.version,
        &template.output_language,
        &template.fields,
        template.custom_instructions.as_deref(),
        config.include_translation,
    );

    let entry = runtime.push_log(
        &project_id,
        "info",
        "analysis",
        format!(
            "阶段二开始：待调用模型 {} 篇，并发数 {}，模型 {}（模板 {} v{}{}）",
            queue_len,
            config.concurrency,
            config.model_id,
            template.name,
            template.version,
            if config.include_translation {
                " · 同步中译标题与摘要"
            } else {
                ""
            }
        ),
    );
    sink.emit_log(&project_id, &entry);

    let semaphore = Arc::new(Semaphore::new(config.concurrency.clamp(1, 10) as usize));
    let circuit_broken = Arc::new(AtomicBool::new(false));
    let done_counter = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let mut handles = Vec::with_capacity(queue_len);

    for paper in queue {
        // Check pause / circuit-break BEFORE acquiring permit so remaining papers stay untouched (attempts == 0)
        if token.is_cancelled() || circuit_broken.load(Ordering::SeqCst) {
            break;
        }

        let permit = tokio::select! {
            _ = token.cancelled() => break,
            p = Arc::clone(&semaphore).acquire_owned() => match p {
                Ok(p) => p,
                Err(_) => break,
            }
        };

        if token.is_cancelled() || circuit_broken.load(Ordering::SeqCst) {
            drop(permit);
            break;
        }

        let db_c = db.clone();
        let runtime_c = runtime.clone();
        let client_c = Arc::clone(&llm_client);
        let sink_c = Arc::clone(&sink);
        let token_c = token.clone();
        let cb_c = Arc::clone(&circuit_broken);
        let pause_slot_c = Arc::clone(&pause_reason_slot);
        let done_c = Arc::clone(&done_counter);

        let pid_c = project_id.clone();
        let tpl_id_c = template.id.clone();
        let tpl_ver_c = template.version;
        let sys_prompt_c = system_prompt.clone();
        let base_url_c = config.base_url.clone();
        let provider_preset_c = config.provider_preset.clone();
        let api_key_c = config.api_key.clone();
        let provider_id_c = config.provider_id.clone();
        let model_id_c = config.model_id.clone();
        let pricing_c = config.model_pricing.clone();
        let timeout_secs = config.timeout_secs;
        let disable_thinking = config.disable_thinking;
        let include_translation = config.include_translation;
        let max_tokens: u32 = if include_translation { 4096 } else { 2000 };
        let base_backoff_ms = config.base_backoff_ms;

        let handle = tokio::spawn(async move {
            let _permit = permit;
            if token_c.is_cancelled() || cb_c.load(Ordering::SeqCst) {
                return;
            }

            let paper_title = paper.title.clone();
            let has_abstract = paper
                .abstract_text
                .as_deref()
                .is_some_and(|s| !s.trim().is_empty());
            let input_pair = build_paper_analysis_input_with_translation(
                &PaperInputFields {
                    title: &paper.title,
                    authors: &paper.authors,
                    journal: paper.journal.as_deref(),
                    publication_year: paper.publication_year,
                    keywords: &paper.keywords,
                    doi: paper.doi.as_deref(),
                    abstract_text: paper.abstract_text.as_deref(),
                },
                include_translation,
            );

            let Some((user_prompt, used_no_abstract_fallback)) = input_pair else {
                let aid = new_id();
                let pid_f = pid_c.clone();
                let pp_id = paper.project_paper_id.clone();
                let p_id = paper.paper_id.clone();
                let tid = tpl_id_c.clone();
                let prov_id = provider_id_c.clone();
                let mod_id = model_id_c.clone();
                let preserved = db_c
                    .run(move |conn| {
                        persist_terminal_failure(
                            conn,
                            &aid,
                            &pid_f,
                            &pp_id,
                            &p_id,
                            &tid,
                            tpl_ver_c,
                            &prov_id,
                            &mod_id,
                            "failed",
                            0,
                            "EMPTY_CONTENT",
                            "标题、题录与摘要均为空，无法分析",
                        )
                    })
                    .await
                    .unwrap_or(false);
                if preserved {
                    runtime_c.record_preserved_failure(&pid_c, "标题、题录与摘要均为空，无法分析");
                }
                let entry = runtime_c.push_log(
                    &pid_c,
                    "warn",
                    "analysis",
                    format!("跳过空内容文献：{paper_title}"),
                );
                sink_c.emit_log(&pid_c, &entry);
                done_c.fetch_add(1, Ordering::SeqCst);
                return;
            };

            if used_no_abstract_fallback {
                let entry = runtime_c.push_log(
                    &pid_c,
                    "info",
                    "analysis",
                    format!("无摘要题录兜底模式：{paper_title}"),
                );
                sink_c.emit_log(&pid_c, &entry);
            }

            // Create fresh analysis_results row (preserving any other project's existing snapshot!)
            let analysis_id = new_id();
            let mut attempts = 0i64;

            // Create initial running record before 1st call
            {
                let aid = analysis_id.clone();
                let pid_i = pid_c.clone();
                let p_id = paper.paper_id.clone();
                let tid = tpl_id_c.clone();
                let prov_id = provider_id_c.clone();
                let mod_id = model_id_c.clone();
                let _ = db_c
                    .run(move |conn| {
                        let now = now_ms();
                        conn.execute(
                            r#"
                            INSERT INTO analysis_results (
                                id, paper_id, project_id, template_id, template_version,
                                provider_id, model_id, status, attempts,
                                created_at, updated_at, deleted_at
                            )
                            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'running', 0, ?8, ?8, NULL)
                            "#,
                            params![aid, p_id, pid_i, tid, tpl_ver_c, prov_id, mod_id, now],
                        )?;
                        Ok(())
                    })
                    .await;
            }

            let mut retry_idx = 0u32;
            loop {
                if token_c.is_cancelled() || cb_c.load(Ordering::SeqCst) {
                    // Request hasn't been sent for this retry -> mark pending/cancelled cleanly if attempts == 0
                    if attempts == 0 {
                        let aid = analysis_id.clone();
                        let _ = db_c
                            .run(move |conn| {
                                conn.execute(
                                    "UPDATE analysis_results SET status = 'pending', updated_at = ?2 WHERE id = ?1",
                                    params![aid, now_ms()],
                                )?;
                                Ok(())
                            })
                            .await;
                    }
                    break;
                }

                attempts += 1;
                {
                    let aid = analysis_id.clone();
                    let att = attempts;
                    let _ = db_c
                        .run(move |conn| {
                            conn.execute(
                                "UPDATE analysis_results SET status = 'running', attempts = ?2, next_retry_at = NULL, updated_at = ?3 WHERE id = ?1",
                                params![aid, att, now_ms()],
                            )?;
                            Ok(())
                        })
                        .await;
                }

                let call_req = ChatCompletionRequest {
                    provider_preset: provider_preset_c.clone(),
                    base_url: base_url_c.clone(),
                    api_key: api_key_c.clone(),
                    model_id: model_id_c.clone(),
                    system_prompt: sys_prompt_c.clone(),
                    user_prompt: user_prompt.clone(),
                    max_tokens,
                    include_translation,
                    timeout_secs,
                    disable_thinking,
                };

                let outcome = tokio::select! {
                    _ = token_c.cancelled() => {
                        // In-flight request cancelled -> mark unknown_billed because request was already sent!
                        // H6: NEVER overwrite `project_papers.active_analysis_id` if a succeeded AI result exists.
                        let aid = analysis_id.clone();
                        let pp_id = paper.project_paper_id.clone();
                        let att = attempts;
                        let preserved = db_c
                            .run(move |conn| {
                                let now = now_ms();
                                let tx = conn.transaction()?;
                                tx.execute(
                                    "UPDATE analysis_results SET status = 'unknown_billed', attempts = ?2, error_code = 'PAUSED_IN_FLIGHT', error_message = '任务暂停时该请求已在途中，结果未知且可能已计费', updated_at = ?3 WHERE id = ?1",
                                    params![aid, att, now],
                                )?;
                                let preserve_old = has_active_succeeded_ai_analysis(&tx, &pp_id)?;
                                if !preserve_old {
                                    tx.execute(
                                        "UPDATE project_papers SET active_analysis_id = ?2, reused_from_cache = 0, updated_at = ?3 WHERE id = ?1",
                                        params![pp_id, aid, now],
                                    )?;
                                }
                                tx.commit()?;
                                Ok(preserve_old)
                            })
                            .await
                            .unwrap_or(false);
                        if preserved {
                            runtime_c.record_preserved_failure(
                                &pid_c,
                                "重跑中断（已保留原成功结果）：任务暂停时该请求已在途中",
                            );
                        }
                        break;
                    }
                    res = client_c.complete(call_req) => res,
                };

                match outcome {
                    Ok(success) => {
                        let mut parsed = parse_three_tier_json(&success.content);
                        // H8: Only extract & remove reserved translation keys when translation is enabled!
                        let (title_zh, abstract_zh) = if include_translation {
                            match parsed.structured.as_mut() {
                                Some(map) => extract_translation_fields(map, has_abstract),
                                None => (None, None),
                            }
                        } else {
                            (None, None)
                        };
                        let p_tok = if success.prompt_tokens > 0 {
                            success.prompt_tokens
                        } else {
                            estimate_tokens(&sys_prompt_c) + estimate_tokens(&user_prompt)
                        };
                        let c_tok = if success.completion_tokens > 0 {
                            success.completion_tokens
                        } else {
                            estimate_tokens(&success.content)
                        };
                        let cost_val = estimate_cost(pricing_c.as_ref(), p_tok, c_tok).unwrap_or(0.0);
                        let cost_currency = pricing_c.as_ref().map(|p| p.currency.clone());

                        let structured_str = parsed
                            .structured
                            .as_ref()
                            .and_then(|m| serde_json::to_string(m).ok());
                        let parse_warn = parsed.parse_warning.clone();

                        // Single SQLite transaction: save analysis_results (with translations & inherited
                        // project-owned manual edits for H1/H6!) + bind project_papers + update project token/cost totals!
                        let aid = analysis_id.clone();
                        let pp_id = paper.project_paper_id.clone();
                        let pid_tx = pid_c.clone();
                        let raw_resp = success.content.clone();
                        let att = attempts;
                        let _ = db_c
                            .run(move |conn| {
                                let now = now_ms();
                                let tx = conn.transaction()?;

                                // H1 + H6: Inherit current project's own manual edits (from `manual_only`
                                // or previous project-owned row) so user edits are NEVER clobbered!
                                // H2: Only inherit when `pp.reused_from_cache == 0 AND ar.project_id == pid_tx`.
                                let inherited_edits: Option<(Option<String>, Option<String>, Option<String>)> = tx
                                    .query_row(
                                        r#"
                                        SELECT ar.edited_json, ar.edited_title_zh, ar.edited_abstract_zh
                                        FROM project_papers pp
                                        INNER JOIN analysis_results ar ON ar.id = pp.active_analysis_id AND ar.deleted_at IS NULL
                                        WHERE pp.id = ?1
                                          AND pp.reused_from_cache = 0
                                          AND ar.project_id = ?2
                                        "#,
                                        params![pp_id, pid_tx],
                                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                                    )
                                    .optional()?;
                                let (inh_edited_json, inh_edited_title_zh, inh_edited_abstract_zh) =
                                    inherited_edits.unwrap_or((None, None, None));

                                tx.execute(
                                    r#"
                                    UPDATE analysis_results
                                    SET status = 'succeeded',
                                        attempts = ?2,
                                        raw_response = ?3,
                                        structured_json = ?4,
                                        edited_json = COALESCE(?5, edited_json),
                                        title_zh = ?6,
                                        abstract_zh = ?7,
                                        edited_title_zh = COALESCE(?8, edited_title_zh),
                                        edited_abstract_zh = COALESCE(?9, edited_abstract_zh),
                                        prompt_tokens = ?10,
                                        completion_tokens = ?11,
                                        estimated_cost_usd = ?12,
                                        cost_currency = ?13,
                                        error_code = NULL,
                                        error_message = ?14,
                                        next_retry_at = NULL,
                                        updated_at = ?15
                                    WHERE id = ?1
                                    "#,
                                    params![
                                        aid,
                                        att,
                                        raw_resp,
                                        structured_str,
                                        inh_edited_json,
                                        title_zh,
                                        abstract_zh,
                                        inh_edited_title_zh,
                                        inh_edited_abstract_zh,
                                        p_tok as i64,
                                        c_tok as i64,
                                        cost_val,
                                        cost_currency,
                                        parse_warn,
                                        now,
                                    ],
                                )?;
                                tx.execute(
                                    r#"
                                    UPDATE project_papers
                                    SET active_analysis_id = ?2,
                                        reused_from_cache = 0,
                                        updated_at = ?3
                                    WHERE id = ?1
                                    "#,
                                    params![pp_id, aid, now],
                                )?;
                                tx.execute(
                                    r#"
                                    UPDATE projects
                                    SET total_prompt_tokens = total_prompt_tokens + ?2,
                                        total_completion_tokens = total_completion_tokens + ?3,
                                        estimated_cost_usd = estimated_cost_usd + ?4,
                                        updated_at = ?5
                                    WHERE id = ?1
                                    "#,
                                    params![pid_tx, p_tok as i64, c_tok as i64, cost_val, now],
                                )?;
                                tx.commit()?;
                                Ok(())
                            })
                            .await;

                        let log_msg = match parsed.parse_warning {
                            Some(_) => format!("分析完成（保留原始文本兜底）：{paper_title}"),
                            None => format!("分析成功：{paper_title}"),
                        };
                        let entry = runtime_c.push_log(&pid_c, "info", "analysis", log_msg);
                        sink_c.emit_log(&pid_c, &entry);
                        break;
                    }
                    Err(LlmCallError::AuthOrQuota { code, message }) => {
                        // Immediate hard circuit breaker!
                        cb_c.store(true, Ordering::SeqCst);
                        if let Ok(mut slot) = pause_slot_c.lock() {
                            *slot = Some("auth_or_quota_circuit_break".into());
                        }
                        token_c.cancel();

                        let aid = analysis_id.clone();
                        let pp_id = paper.project_paper_id.clone();
                        let att = attempts;
                        let code_c = code.clone();
                        let msg_c = message.clone();
                        let preserved = db_c
                            .run(move |conn| {
                                let now = now_ms();
                                let tx = conn.transaction()?;
                                tx.execute(
                                    "UPDATE analysis_results SET status = 'failed', attempts = ?2, error_code = ?3, error_message = ?4, updated_at = ?5 WHERE id = ?1",
                                    params![aid, att, code_c, msg_c, now],
                                )?;
                                // H6: Preserve prior succeeded AI analysis on rerun failure!
                                let preserve_old = has_active_succeeded_ai_analysis(&tx, &pp_id)?;
                                if !preserve_old {
                                    tx.execute(
                                        "UPDATE project_papers SET active_analysis_id = ?2, reused_from_cache = 0, updated_at = ?3 WHERE id = ?1",
                                        params![pp_id, aid, now],
                                    )?;
                                }
                                tx.commit()?;
                                Ok(preserve_old)
                            })
                            .await
                            .unwrap_or(false);
                        if preserved {
                            runtime_c.record_preserved_failure(&pid_c, format!("重跑失败（已保留原结果）：{message}"));
                        }

                        let entry = runtime_c.push_log(
                            &pid_c,
                            "error",
                            "analysis",
                            format!("触发熔断（{code}）：{message}"),
                        );
                        sink_c.emit_log(&pid_c, &entry);
                        break;
                    }
                    Err(LlmCallError::Timeout { message }) => {
                        // Request was sent -> mark unknown_billed, NEVER auto-retry!
                        let aid = analysis_id.clone();
                        let pp_id = paper.project_paper_id.clone();
                        let att = attempts;
                        let msg_c = message.clone();
                        let preserved = db_c
                            .run(move |conn| {
                                let now = now_ms();
                                let tx = conn.transaction()?;
                                tx.execute(
                                    "UPDATE analysis_results SET status = 'unknown_billed', attempts = ?2, error_code = 'REQUEST_TIMEOUT', error_message = ?3, updated_at = ?4 WHERE id = ?1",
                                    params![aid, att, msg_c, now],
                                )?;
                                // H6: Preserve prior succeeded AI analysis on rerun timeout!
                                let preserve_old = has_active_succeeded_ai_analysis(&tx, &pp_id)?;
                                if !preserve_old {
                                    tx.execute(
                                        "UPDATE project_papers SET active_analysis_id = ?2, reused_from_cache = 0, updated_at = ?3 WHERE id = ?1",
                                        params![pp_id, aid, now],
                                    )?;
                                }
                                tx.commit()?;
                                Ok(preserve_old)
                            })
                            .await
                            .unwrap_or(false);
                        if preserved {
                            runtime_c.record_preserved_failure(&pid_c, format!("重跑超时（已保留原结果）：{message}"));
                        }

                        let entry = runtime_c.push_log(
                            &pid_c,
                            "warn",
                            "analysis",
                            format!("请求超时（结果未知·可能已计费，不自动重跑）：{paper_title}"),
                        );
                        sink_c.emit_log(&pid_c, &entry);
                        break;
                    }
                    Err(
                        err @ (LlmCallError::RateLimited { .. } | LlmCallError::Transient { .. }),
                    ) => {
                        if retry_idx < MAX_RETRIES {
                            retry_idx += 1;
                            let delay_ms = compute_backoff_ms(&err, retry_idx, base_backoff_ms);
                            let next_retry_at = now_ms() + delay_ms as i64;
                            let aid = analysis_id.clone();
                            let err_code = err.code().to_string();
                            let err_msg = err.message().to_string();
                            let att = attempts;
                            let _ = db_c
                                .run(move |conn| {
                                    conn.execute(
                                        "UPDATE analysis_results SET attempts = ?2, error_code = ?3, error_message = ?4, next_retry_at = ?5, updated_at = ?6 WHERE id = ?1",
                                        params![aid, att, err_code, err_msg, next_retry_at, now_ms()],
                                    )?;
                                    Ok(())
                                })
                                .await;

                            let entry = runtime_c.push_log(
                                &pid_c,
                                "warn",
                                "analysis",
                                format!(
                                    "第 {retry_idx}/{MAX_RETRIES} 次退避重试（等待 {}ms）：{paper_title} — {}",
                                    delay_ms,
                                    err.message()
                                ),
                            );
                            sink_c.emit_log(&pid_c, &entry);

                            let cancelled_during_backoff = tokio::select! {
                                _ = token_c.cancelled() => true,
                                _ = tokio::time::sleep(Duration::from_millis(delay_ms)) => false,
                            };
                            if cancelled_during_backoff {
                                // P1-2 + H6: Never leave an orphan 'running' row, and preserve old succeeded result!
                                let aid = analysis_id.clone();
                                let pp_id = paper.project_paper_id.clone();
                                let att = attempts;
                                let preserved = db_c
                                    .run(move |conn| {
                                        let now = now_ms();
                                        let tx = conn.transaction()?;
                                        tx.execute(
                                            "UPDATE analysis_results SET status = 'failed', attempts = ?2, error_code = 'PAUSED_DURING_BACKOFF', error_message = '退避重试等待期间任务已暂停，可一键继续重跑', next_retry_at = NULL, updated_at = ?3 WHERE id = ?1",
                                            params![aid, att, now],
                                        )?;
                                        let preserve_old = has_active_succeeded_ai_analysis(&tx, &pp_id)?;
                                        if !preserve_old {
                                            tx.execute(
                                                "UPDATE project_papers SET active_analysis_id = ?2, reused_from_cache = 0, updated_at = ?3 WHERE id = ?1",
                                                params![pp_id, aid, now],
                                            )?;
                                        }
                                        tx.commit()?;
                                        Ok(preserve_old)
                                    })
                                    .await
                                    .unwrap_or(false);
                                if preserved {
                                    runtime_c.record_preserved_failure(
                                        &pid_c,
                                        "重跑在退避等待期间已暂停（已保留原成功结果）",
                                    );
                                }
                                break;
                            }
                            continue;
                        }

                        // Retries exhausted -> mark failed
                        let aid = analysis_id.clone();
                        let pp_id = paper.project_paper_id.clone();
                        let att = attempts;
                        let code_c = err.code().to_string();
                        let msg_c = format!("重试 {MAX_RETRIES} 次后仍失败：{}", err.message());
                        let msg_for_log = msg_c.clone();
                        let preserved = db_c
                            .run(move |conn| {
                                let now = now_ms();
                                let tx = conn.transaction()?;
                                tx.execute(
                                    "UPDATE analysis_results SET status = 'failed', attempts = ?2, error_code = ?3, error_message = ?4, next_retry_at = NULL, updated_at = ?5 WHERE id = ?1",
                                    params![aid, att, code_c, msg_c, now],
                                )?;
                                // H6: Preserve prior succeeded AI analysis on rerun failure!
                                let preserve_old = has_active_succeeded_ai_analysis(&tx, &pp_id)?;
                                if !preserve_old {
                                    tx.execute(
                                        "UPDATE project_papers SET active_analysis_id = ?2, reused_from_cache = 0, updated_at = ?3 WHERE id = ?1",
                                        params![pp_id, aid, now],
                                    )?;
                                }
                                tx.commit()?;
                                Ok(preserve_old)
                            })
                            .await
                            .unwrap_or(false);
                        if preserved {
                            runtime_c.record_preserved_failure(&pid_c, format!("重跑失败（已保留原结果）：{msg_for_log}"));
                        }

                        let entry = runtime_c.push_log(
                            &pid_c,
                            "error",
                            "analysis",
                            format!("分析失败：{paper_title} — {}", err.message()),
                        );
                        sink_c.emit_log(&pid_c, &entry);
                        break;
                    }
                    Err(LlmCallError::BadResponse { message }) => {
                        let aid = analysis_id.clone();
                        let pp_id = paper.project_paper_id.clone();
                        let att = attempts;
                        let msg_c = message.clone();
                        let preserved = db_c
                            .run(move |conn| {
                                let now = now_ms();
                                let tx = conn.transaction()?;
                                tx.execute(
                                    "UPDATE analysis_results SET status = 'failed', attempts = ?2, error_code = 'BAD_RESPONSE', error_message = ?3, updated_at = ?4 WHERE id = ?1",
                                    params![aid, att, msg_c, now],
                                )?;
                                // H6: Preserve prior succeeded AI analysis on rerun bad response!
                                let preserve_old = has_active_succeeded_ai_analysis(&tx, &pp_id)?;
                                if !preserve_old {
                                    tx.execute(
                                        "UPDATE project_papers SET active_analysis_id = ?2, reused_from_cache = 0, updated_at = ?3 WHERE id = ?1",
                                        params![pp_id, aid, now],
                                    )?;
                                }
                                tx.commit()?;
                                Ok(preserve_old)
                            })
                            .await
                            .unwrap_or(false);
                        if preserved {
                            runtime_c.record_preserved_failure(&pid_c, format!("重跑失败（已保留原结果）：{message}"));
                        }

                        let entry = runtime_c.push_log(
                            &pid_c,
                            "error",
                            "analysis",
                            format!("分析失败：{paper_title} — {message}"),
                        );
                        sink_c.emit_log(&pid_c, &entry);
                        break;
                    }
                }
            }

            let finished_now = done_c.fetch_add(1, Ordering::SeqCst) + 1;
            if let Ok(mut snap) = build_db_snapshot(&db_c, &runtime_c, &pid_c).await {
                snap.status = "running".into();
                snap.active_stage = "analysis".into();
                snap.analysis_total = queue_len;
                snap.analysis_done = finished_now;
                snap.run_queue_total = queue_len;
                snap.run_queue_done = finished_now;
                snap.current_paper_title = Some(paper_title);
                runtime_c.update_snapshot(snap.clone());
                sink_c.emit_progress(&snap);
            }
        });

        handles.push(handle);
    }

    for h in handles {
        let _ = h.await;
    }

    // Finalize project status
    let pause_reason = pause_reason_slot
        .lock()
        .ok()
        .and_then(|g| g.clone());
    let was_paused = token.is_cancelled() || circuit_broken.load(Ordering::SeqCst);

    let (final_status, final_pause_reason) = if was_paused {
        (
            "paused".to_string(),
            Some(pause_reason.unwrap_or_else(|| "user_paused".to_string())),
        )
    } else {
        ("completed".to_string(), None)
    };

    let pid_fin = project_id.clone();
    let st_fin = final_status.clone();
    let pr_fin = final_pause_reason.clone();
    db.run(move |conn| {
        conn.execute(
            "UPDATE projects SET status = ?2, pause_reason = ?3, updated_at = ?4 WHERE id = ?1",
            params![pid_fin, st_fin, pr_fin, now_ms()],
        )?;
        Ok(())
    })
    .await?;

    let mut final_snap = build_db_snapshot(db, runtime, &project_id).await?;
    final_snap.status = final_status;
    final_snap.pause_reason = final_pause_reason;
    final_snap.active_stage = "idle".into();
    final_snap.analysis_total = queue_len;
    final_snap.analysis_done = done_counter.load(Ordering::SeqCst);
    final_snap.run_queue_total = queue_len;
    final_snap.run_queue_done = final_snap.analysis_done;
    final_snap.current_paper_title = None;
    let entry = runtime.push_log(
        &project_id,
        if was_paused { "warn" } else { "info" },
        "analysis",
        if was_paused {
            format!(
                "批量任务已暂停（原因：{}），已完成 {}/{} 篇",
                final_snap.pause_reason.as_deref().unwrap_or("paused"),
                final_snap.analysis_done,
                queue_len
            )
        } else {
            format!(
                "批量分析结束：成功 {}，缓存复用 {}，失败 {}，结果未知 {}",
                final_snap.succeeded_count,
                final_snap.cached_count,
                final_snap.failed_count,
                final_snap.unknown_billed_count
            )
        },
    );
    sink.emit_log(&project_id, &entry);
    final_snap.logs = runtime.get_logs(&project_id);
    runtime.update_snapshot(final_snap.clone());
    sink.emit_state(&final_snap);

    let _ = project; // keep reference clarity
    Ok(final_snap)
}

fn compute_backoff_ms(err: &LlmCallError, retry_idx: u32, base_backoff_ms: u64) -> u64 {
    if let LlmCallError::RateLimited {
        retry_after_secs: Some(secs),
        ..
    } = err
    {
        if base_backoff_ms == 0 {
            return 0;
        }
        // In normal production runs, strictly honor Retry-After (+ small jitter)
        let jitter: u64 = rand::thread_rng().gen_range(0..250);
        return secs.saturating_mul(1000).saturating_add(jitter);
    }

    if base_backoff_ms == 0 {
        return 0;
    }
    let exp = base_backoff_ms.saturating_mul(1u64 << retry_idx.saturating_sub(1));
    let jitter_cap = (exp / 3).max(1);
    let jitter: u64 = rand::thread_rng().gen_range(0..=jitter_cap);
    exp.saturating_add(jitter).min(30_000)
}

#[allow(clippy::too_many_arguments)]
fn persist_terminal_failure(
    conn: &mut Connection,
    analysis_id: &str,
    project_id: &str,
    project_paper_id: &str,
    paper_id: &str,
    template_id: &str,
    template_version: i64,
    provider_id: &str,
    model_id: &str,
    status: &str,
    attempts: i64,
    error_code: &str,
    error_message: &str,
) -> AppResult<bool> {
    let now = now_ms();
    let tx = conn.transaction()?;
    tx.execute(
        r#"
        INSERT INTO analysis_results (
            id, paper_id, project_id, template_id, template_version,
            provider_id, model_id, status, attempts,
            error_code, error_message, created_at, updated_at, deleted_at
        )
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?12, NULL)
        "#,
        params![
            analysis_id,
            paper_id,
            project_id,
            template_id,
            template_version,
            provider_id,
            model_id,
            status,
            attempts,
            error_code,
            error_message,
            now,
        ],
    )?;
    // H6: Preserve prior succeeded AI analysis if present.
    let preserve_old = has_active_succeeded_ai_analysis(&tx, project_paper_id)?;
    if !preserve_old {
        tx.execute(
            "UPDATE project_papers SET active_analysis_id = ?2, reused_from_cache = 0, updated_at = ?3 WHERE id = ?1",
            params![project_paper_id, analysis_id, now],
        )?;
    }
    tx.commit()?;
    Ok(preserve_old)
}

fn select_and_bind_target_queue(
    conn: &mut Connection,
    project_id: &str,
    template_id: &str,
    template_version: i64,
    mode: &BatchTargetMode,
    rerun_missing_translation: bool,
) -> AppResult<(Vec<QueuedPaperRow>, usize)> {
    let tx = conn.transaction()?;
    let now = now_ms();

    let mut stmt = tx.prepare(
        r#"
        SELECT
            pp.id,
            pa.id,
            pa.title,
            pa.authors_json,
            pa.journal_full,
            pa.journal_abbr,
            pa.publication_year,
            pa.keywords_json,
            pa.doi,
            pa.abstract_text,
            ar.status,
            ar.template_id,
            ar.template_version,
            ar.title_zh,
            ar.abstract_zh,
            ar.edited_json,
            ar.edited_title_zh,
            ar.edited_abstract_zh,
            ar.project_id,
            ar.provider_id,
            ar.model_id,
            pp.reused_from_cache
        FROM project_papers pp
        INNER JOIN papers pa ON pa.id = pp.paper_id AND pa.deleted_at IS NULL
        LEFT JOIN analysis_results ar ON ar.id = pp.active_analysis_id AND ar.deleted_at IS NULL
        WHERE pp.project_id = ?1 AND pp.deleted_at IS NULL
        ORDER BY pp.created_at ASC
        "#,
    )?;

    let rows: Vec<_> = stmt
        .query_map(params![project_id], |r| {
            let authors_json: String = r.get(3)?;
            let kw_json: String = r.get(7)?;
            let j_full: Option<String> = r.get(4)?;
            let j_abbr: Option<String> = r.get(5)?;
            let ar_title_zh: Option<String> = r.get(13)?;
            let ar_abstract_zh: Option<String> = r.get(14)?;
            let ar_edited_json: Option<String> = r.get(15)?;
            let ar_edited_title_zh: Option<String> = r.get(16)?;
            let ar_edited_abstract_zh: Option<String> = r.get(17)?;
            let ar_project_id: Option<String> = r.get(18)?;
            let ar_provider_id: Option<String> = r.get(19)?;
            let ar_model_id: Option<String> = r.get(20)?;
            let reused_flag = r.get::<_, i64>(21)? != 0;
            let is_owned = !reused_flag && ar_project_id.as_deref() == Some(project_id);
            let has_trans = ar_title_zh.as_deref().is_some_and(|s| !s.trim().is_empty())
                || ar_abstract_zh.as_deref().is_some_and(|s| !s.trim().is_empty())
                || (is_owned
                    && (ar_edited_title_zh.as_deref().is_some_and(|s| !s.trim().is_empty())
                        || ar_edited_abstract_zh
                            .as_deref()
                            .is_some_and(|s| !s.trim().is_empty())));
            Ok((
                QueuedPaperRow {
                    project_paper_id: r.get(0)?,
                    paper_id: r.get(1)?,
                    title: r.get(2)?,
                    authors: serde_json::from_str(&authors_json).unwrap_or_default(),
                    journal: j_full.filter(|s| !s.trim().is_empty()).or(j_abbr),
                    publication_year: r.get(6)?,
                    keywords: serde_json::from_str(&kw_json).unwrap_or_default(),
                    doi: r.get(8)?,
                    abstract_text: r.get(9)?,
                },
                r.get::<_, Option<String>>(10)?,
                r.get::<_, Option<String>>(11)?,
                r.get::<_, Option<i64>>(12)?,
                has_trans,
                is_owned,
                ar_provider_id,
                ar_model_id,
                (ar_edited_json, ar_edited_title_zh, ar_edited_abstract_zh),
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    drop(stmt);

    let mut queue = Vec::new();
    let mut newly_cached = 0usize;

    for (
        row,
        ar_status,
        ar_tpl_id,
        ar_tpl_ver,
        has_trans,
        is_owned,
        ar_provider_id,
        ar_model_id,
        (owned_edited_json, owned_edited_title_zh, owned_edited_abstract_zh),
    ) in rows
    {
        let same_tpl =
            ar_tpl_id.as_deref() == Some(template_id) && ar_tpl_ver == Some(template_version);
        let is_ai_succeeded = is_real_ai_succeeded(
            ar_status.as_deref(),
            ar_provider_id.as_deref(),
            ar_model_id.as_deref(),
        );
        let has_owned_manual_edits = is_owned
            && (owned_edited_json.as_deref().is_some_and(|s| {
                let t = s.trim();
                !t.is_empty() && t != "null" && t != "{}"
            }) || owned_edited_title_zh
                .as_deref()
                .is_some_and(|s| !s.trim().is_empty())
                || owned_edited_abstract_zh
                    .as_deref()
                    .is_some_and(|s| !s.trim().is_empty()));

        match mode {
            BatchTargetMode::ForceSinglePaper(target_pid) => {
                if row.paper_id == *target_pid {
                    queue.push(row);
                    break;
                }
            }
            BatchTargetMode::RetryFailed {
                include_unknown_billed,
            } => {
                let is_failed = same_tpl && ar_status.as_deref() == Some("failed");
                let is_unknown = same_tpl && ar_status.as_deref() == Some("unknown_billed");
                if is_failed || (*include_unknown_billed && is_unknown) {
                    queue.push(row);
                }
            }
            BatchTargetMode::PendingOnly => {
                // Never silently re-run unknown_billed papers!
                if same_tpl && ar_status.as_deref() == Some("unknown_billed") {
                    continue;
                }
                // H1: Only skip real AI `succeeded` rows (NEVER `manual_only`!)
                if same_tpl && is_ai_succeeded {
                    if rerun_missing_translation && !has_trans {
                        queue.push(row);
                    }
                    continue;
                }

                // Auto-bind cross-project same-template succeeded AI cache (preferring translated rows)
                if let Some((cached_id, cache_has_trans)) = find_cross_project_succeeded_analysis(
                    &tx,
                    &row.paper_id,
                    template_id,
                    template_version,
                )? {
                    let effective_has_trans = cache_has_trans || has_trans;
                    if !(rerun_missing_translation && !effective_has_trans) {
                        if has_owned_manual_edits {
                            struct CachedAnalysisCopy {
                                provider_id: Option<String>,
                                model_id: String,
                                attempts: i64,
                                raw_response: Option<String>,
                                structured_json: Option<String>,
                                title_zh: Option<String>,
                                abstract_zh: Option<String>,
                                prompt_tokens: i64,
                                completion_tokens: i64,
                                estimated_cost_usd: f64,
                                cost_currency: Option<String>,
                            }
                            // H1: Merge cached AI originals with this project's existing manual edits via CoW!
                            let src: Option<CachedAnalysisCopy> = tx
                                .query_row(
                                    r#"
                                    SELECT provider_id, model_id, attempts, raw_response,
                                           structured_json, title_zh, abstract_zh,
                                           prompt_tokens, completion_tokens, estimated_cost_usd, cost_currency
                                    FROM analysis_results
                                    WHERE id = ?1 AND deleted_at IS NULL
                                    "#,
                                    params![cached_id],
                                    |r| {
                                        Ok(CachedAnalysisCopy {
                                            provider_id: r.get(0)?,
                                            model_id: r.get(1)?,
                                            attempts: r.get(2)?,
                                            raw_response: r.get(3)?,
                                            structured_json: r.get(4)?,
                                            title_zh: r.get(5)?,
                                            abstract_zh: r.get(6)?,
                                            prompt_tokens: r.get(7)?,
                                            completion_tokens: r.get(8)?,
                                            estimated_cost_usd: r.get(9)?,
                                            cost_currency: r.get(10)?,
                                        })
                                    },
                                )
                                .optional()?;
                            if let Some(s) = src {
                                let merged_aid = new_id();
                                tx.execute(
                                    r#"
                                    INSERT INTO analysis_results (
                                        id, paper_id, project_id, template_id, template_version,
                                        provider_id, model_id, status, attempts,
                                        raw_response, structured_json, edited_json,
                                        title_zh, abstract_zh, edited_title_zh, edited_abstract_zh,
                                        prompt_tokens, completion_tokens, estimated_cost_usd, cost_currency,
                                        created_at, updated_at, deleted_at
                                    )
                                    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'succeeded', ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?20, NULL)
                                    "#,
                                    params![
                                        merged_aid,
                                        row.paper_id,
                                        project_id,
                                        template_id,
                                        template_version,
                                        s.provider_id,
                                        s.model_id,
                                        s.attempts,
                                        s.raw_response,
                                        s.structured_json,
                                        owned_edited_json,
                                        s.title_zh,
                                        s.abstract_zh,
                                        owned_edited_title_zh,
                                        owned_edited_abstract_zh,
                                        s.prompt_tokens,
                                        s.completion_tokens,
                                        s.estimated_cost_usd,
                                        s.cost_currency,
                                        now,
                                    ],
                                )?;
                                tx.execute(
                                    "UPDATE project_papers SET active_analysis_id = ?2, reused_from_cache = 0, updated_at = ?3 WHERE id = ?1",
                                    params![row.project_paper_id, merged_aid, now],
                                )?;
                                newly_cached += 1;
                                continue;
                            }
                        }

                        tx.execute(
                            "UPDATE project_papers SET active_analysis_id = ?2, reused_from_cache = 1, updated_at = ?3 WHERE id = ?1",
                            params![row.project_paper_id, cached_id, now],
                        )?;
                        newly_cached += 1;
                        continue;
                    }
                }

                queue.push(row);
            }
        }
    }

    tx.commit()?;
    Ok((queue, newly_cached))
}

pub async fn build_db_snapshot(
    db: &Database,
    runtime: &BatchRuntimeRegistry,
    project_id: &str,
) -> AppResult<BatchProgressSnapshot> {
    let pid = project_id.to_string();
    let mut snap = db
        .run(move |conn| query_project_batch_snapshot(conn, &pid))
        .await?;
    if let Some(live) = runtime.get_snapshot(project_id) {
        snap.active_stage = live.active_stage;
        snap.metrics_total = live.metrics_total;
        snap.metrics_done = live.metrics_done;
        snap.metrics_skipped = live.metrics_skipped;
        snap.analysis_total = live.analysis_total;
        snap.analysis_done = live.analysis_done;
        snap.run_queue_total = live.run_queue_total;
        snap.run_queue_done = live.run_queue_done;
        snap.current_paper_title = live.current_paper_title;
        snap.logs = live.logs;
    } else {
        snap.logs = runtime.get_logs(project_id);
    }

    // H6: Merge in-run preserved rerun failure reasons so they remain visible in failure summaries
    let preserved_failures = runtime.get_preserved_failures(project_id);
    if !preserved_failures.is_empty() {
        let mut merged: HashMap<String, usize> = snap
            .top_failure_reasons
            .into_iter()
            .map(|f| (f.reason, f.count))
            .collect();
        for (reason, count) in preserved_failures {
            *merged.entry(reason).or_insert(0) += count;
        }
        let mut combined: Vec<FailureReasonCount> = merged
            .into_iter()
            .map(|(reason, count)| FailureReasonCount { reason, count })
            .collect();
        combined.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.reason.cmp(&b.reason)));
        combined.truncate(5);
        snap.top_failure_reasons = combined;
    }

    Ok(snap)
}

pub fn query_project_batch_snapshot(
    conn: &Connection,
    project_id: &str,
) -> AppResult<BatchProgressSnapshot> {
    let (status, pause_reason, prompt_tokens, completion_tokens, cost_usd): (
        String,
        Option<String>,
        i64,
        i64,
        f64,
    ) = conn.query_row(
        "SELECT status, pause_reason, total_prompt_tokens, total_completion_tokens, estimated_cost_usd FROM projects WHERE id = ?1 AND deleted_at IS NULL",
        params![project_id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
    )?;

    let mut stmt = conn.prepare(
        r#"
        SELECT pp.reused_from_cache, ar.status, ar.error_message, ar.provider_id, ar.model_id
        FROM project_papers pp
        INNER JOIN papers pa ON pa.id = pp.paper_id AND pa.deleted_at IS NULL
        LEFT JOIN analysis_results ar ON ar.id = pp.active_analysis_id AND ar.deleted_at IS NULL
        WHERE pp.project_id = ?1 AND pp.deleted_at IS NULL
        "#,
    )?;

    let mut project_total_papers = 0usize;
    let mut succeeded_count = 0usize;
    let mut cached_count = 0usize;
    let mut failed_count = 0usize;
    let mut unknown_billed_count = 0usize;
    let mut reason_counts: HashMap<String, usize> = HashMap::new();

    let rows = stmt.query_map(params![project_id], |r| {
        Ok((
            r.get::<_, i64>(0)? != 0,
            r.get::<_, Option<String>>(1)?,
            r.get::<_, Option<String>>(2)?,
            r.get::<_, Option<String>>(3)?,
            r.get::<_, Option<String>>(4)?,
        ))
    })?;

    for row in rows {
        let (reused, st, err_msg, provider_id, model_id) = row?;
        project_total_papers += 1;
        if is_real_ai_succeeded(st.as_deref(), provider_id.as_deref(), model_id.as_deref()) {
            if reused {
                cached_count += 1;
            } else {
                succeeded_count += 1;
            }
            continue;
        }
        match st.as_deref() {
            Some("failed") => {
                failed_count += 1;
                let key = err_msg
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(|s| s.chars().take(80).collect::<String>())
                    .unwrap_or_else(|| "未知失败原因".into());
                *reason_counts.entry(key).or_insert(0) += 1;
            }
            Some("unknown_billed") => {
                unknown_billed_count += 1;
            }
            _ => {}
        }
    }

    let mut top_failure_reasons: Vec<FailureReasonCount> = reason_counts
        .into_iter()
        .map(|(reason, count)| FailureReasonCount { reason, count })
        .collect();
    top_failure_reasons.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.reason.cmp(&b.reason)));
    top_failure_reasons.truncate(5);

    let cost_by_currency: BTreeMap<String, f64> =
        repo::compute_project_cost_by_currency(conn, project_id)?;

    let settings = repo::load_app_settings(conn, false, false).unwrap_or_default();
    let cost_currency = if cost_by_currency.len() == 1 {
        cost_by_currency.keys().next().cloned()
    } else if cost_by_currency.is_empty() {
        settings.batch_analysis_slot.as_ref().and_then(|slot| {
            let provider = repo::get_provider(conn, &slot.provider_id).ok().flatten();
            resolve_model_pricing(provider.as_ref(), Some(&slot.model_id)).map(|p| p.currency)
        })
    } else {
        None
    };

    let project_succeeded_total = succeeded_count + cached_count;

    Ok(BatchProgressSnapshot {
        project_id: project_id.to_string(),
        status,
        pause_reason,
        active_stage: "idle".into(),
        metrics_total: 0,
        metrics_done: 0,
        metrics_skipped: false,
        analysis_total: 0,
        analysis_done: 0,
        run_queue_total: 0,
        run_queue_done: 0,
        project_total_papers,
        project_succeeded_total,
        succeeded_count,
        cached_count,
        failed_count,
        unknown_billed_count,
        current_paper_title: None,
        total_prompt_tokens: prompt_tokens,
        total_completion_tokens: completion_tokens,
        estimated_cost_usd: cost_usd,
        cost_currency,
        cost_by_currency,
        top_failure_reasons,
        logs: vec![],
    })
}

pub fn get_paper_analysis_detail(
    conn: &Connection,
    project_id: &str,
    paper_id: &str,
) -> AppResult<Option<AnalysisDetailDto>> {
    let pp_info: Option<(Option<String>, bool)> = conn
        .query_row(
            "SELECT active_analysis_id, reused_from_cache FROM project_papers WHERE project_id = ?1 AND paper_id = ?2 AND deleted_at IS NULL",
            params![project_id, paper_id],
            |r| Ok((r.get(0)?, r.get::<_, i64>(1)? != 0)),
        )
        .optional()?;

    let Some((Some(aid), reused_flag)) = pp_info else {
        return Ok(None);
    };

    conn.query_row(
        r#"
        SELECT
            id, paper_id, project_id, template_id, template_version,
            provider_id, model_id, status, attempts,
            raw_response, structured_json, edited_json,
            title_zh, abstract_zh, edited_title_zh, edited_abstract_zh,
            prompt_tokens, completion_tokens, estimated_cost_usd, cost_currency,
            error_code, error_message, updated_at
        FROM analysis_results
        WHERE id = ?1 AND deleted_at IS NULL
        "#,
        params![aid],
        |r| {
            let row_project_id: Option<String> = r.get(2)?;
            let structured_str: Option<String> = r.get(10)?;
            let raw_edited_str: Option<String> = r.get(11)?;
            let ai_title_zh: Option<String> = r.get(12)?;
            let ai_abstract_zh: Option<String> = r.get(13)?;
            let raw_edited_title_zh: Option<String> = r.get(14)?;
            let raw_edited_abstract_zh: Option<String> = r.get(15)?;

            // H2: Cross-project reused rows NEVER expose source project's private `edited_*`!
            let is_foreign = reused_flag || row_project_id.as_deref() != Some(project_id);
            let edited_str = if is_foreign { None } else { raw_edited_str };
            let edited_title_zh = if is_foreign { None } else { raw_edited_title_zh };
            let edited_abstract_zh = if is_foreign { None } else { raw_edited_abstract_zh };

            let edited_json: Option<serde_json::Value> =
                edited_str.as_deref().and_then(|s| serde_json::from_str(s).ok());
            let has_edited_json = edited_str.as_deref().is_some_and(|s| {
                let t = s.trim();
                !t.is_empty() && t != "null" && t != "{}"
            });
            let has_manual_edits = !is_foreign
                && (has_edited_json
                    || edited_title_zh.as_deref().is_some_and(|s| !s.trim().is_empty())
                    || edited_abstract_zh
                        .as_deref()
                        .is_some_and(|s| !s.trim().is_empty()));

            let title_zh = edited_title_zh.clone().or_else(|| ai_title_zh.clone());
            let abstract_zh = edited_abstract_zh.clone().or_else(|| ai_abstract_zh.clone());
            Ok(AnalysisDetailDto {
                id: r.get(0)?,
                paper_id: r.get(1)?,
                project_id: row_project_id,
                template_id: r.get(3)?,
                template_version: r.get(4)?,
                provider_id: r.get(5)?,
                model_id: r.get(6)?,
                status: r.get(7)?,
                attempts: r.get(8)?,
                raw_response: r.get(9)?,
                structured_json: structured_str.and_then(|s| serde_json::from_str(&s).ok()),
                edited_json,
                title_zh,
                abstract_zh,
                ai_title_zh,
                ai_abstract_zh,
                edited_title_zh,
                edited_abstract_zh,
                has_manual_edits,
                prompt_tokens: r.get(16)?,
                completion_tokens: r.get(17)?,
                estimated_cost_usd: r.get(18)?,
                cost_currency: r.get(19)?,
                error_code: r.get(20)?,
                error_message: r.get(21)?,
                updated_at: r.get(22)?,
            })
        },
    )
    .optional()
    .map_err(Into::into)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::batch::clients::ChatCompletionSuccess;
    use crate::dedup::ingest_papers_batch;
    use crate::models::{CreateProjectInput, PaperCandidate};
    use async_trait::async_trait;
    use serde_json::Value;
    use std::sync::atomic::AtomicUsize;

    struct DummyEasyScholar;
    #[async_trait]
    impl EasyScholarClient for DummyEasyScholar {
        async fn fetch_publication_rank(&self, _j: &str, _k: &str) -> AppResult<Value> {
            Ok(json!({ "code": 200, "data": { "officialRank": { "all": { "sciif": "10.0", "xdu": "A类" } } } }))
        }
    }

    type MockHandler = Box<
        dyn Fn(usize, &ChatCompletionRequest) -> Result<ChatCompletionSuccess, LlmCallError>
            + Send
            + Sync,
    >;

    struct ScriptedLlmClient {
        calls: AtomicUsize,
        handler: MockHandler,
    }

    impl ScriptedLlmClient {
        fn new(handler: MockHandler) -> Arc<Self> {
            Arc::new(Self {
                calls: AtomicUsize::new(0),
                handler,
            })
        }

        fn call_count(&self) -> usize {
            self.calls.load(Ordering::SeqCst)
        }
    }

    #[async_trait]
    impl LlmChatClient for ScriptedLlmClient {
        async fn complete(
            &self,
            req: ChatCompletionRequest,
        ) -> Result<ChatCompletionSuccess, LlmCallError> {
            let idx = self.calls.fetch_add(1, Ordering::SeqCst);
            (self.handler)(idx, &req)
        }
    }

    async fn create_project_with_papers(
        db: &Database,
        name: &str,
        papers: Vec<PaperCandidate>,
    ) -> String {
        let n = name.to_string();
        let proj = db
            .run(move |conn| {
                projects::create_project(
                    conn,
                    CreateProjectInput {
                        name: n,
                        description: "".into(),
                        source_mode: Some("local_import".into()),
                        template_id: None,
                        download_limit: Some(20),
                        selected_metrics: vec!["sciif".into()],
                        ..Default::default()
                    },
                )
            })
            .await
            .unwrap();
        let pid = proj.id.clone();
        db.run(move |conn| ingest_papers_batch(conn, &pid, papers))
            .await
            .unwrap();
        proj.id
    }

    fn sample_paper(id_num: &str, title: &str, abs: Option<&str>) -> PaperCandidate {
        PaperCandidate {
            pmid: Some(id_num.into()),
            doi: Some(format!("10.1000/p{id_num}")),
            title: title.into(),
            authors: vec!["Alice Zhang".into()],
            journal_full: Some("Nature Medicine".into()),
            journal_abbr: Some("Nat Med".into()),
            publication_year: Some(2025),
            keywords: vec!["AI".into()],
            abstract_text: abs.map(str::to_string),
            extra_fields: Default::default(),
            raw_record: None,
            source_type: "wos".into(),
            source_file: None,
        }
    }

    fn base_config(project_id: &str, model_id: &str, concurrency: u32) -> BatchRunConfig {
        BatchRunConfig {
            project_id: project_id.to_string(),
            mode: BatchTargetMode::PendingOnly,
            concurrency,
            timeout_secs: 30,
            include_easyscholar: false,
            disable_thinking: true,
            include_translation: true,
            rerun_missing_translation: false,
            provider_id: "prov-mock".into(),
            provider_preset: "siliconflow".into(),
            base_url: "https://api.siliconflow.cn/v1".into(),
            api_key: Some("sk-mock".into()),
            model_id: model_id.into(),
            model_pricing: Some(ModelPricing::cny(1.0, 2.0)),
            easyscholar_key: None,
            base_backoff_ms: 0, // instant backoff in unit tests
        }
    }

    #[tokio::test]
    async fn retries_429_and_500_up_to_three_times_and_commits_atomically() {
        let db = Database::open_in_memory().unwrap();
        let pid = create_project_with_papers(
            &db,
            "Retry Test",
            vec![sample_paper("101", "Paper 101", Some("Abstract 101"))],
        )
        .await;

        // Fail 1st (429 with Retry-After), 2nd (500), succeed on 3rd attempt
        let llm = ScriptedLlmClient::new(Box::new(|call_idx, req| {
            assert!(req.disable_thinking);
            match call_idx {
                0 => Err(LlmCallError::RateLimited {
                    retry_after_secs: Some(1),
                    message: "429 Too Many Requests".into(),
                }),
                1 => Err(LlmCallError::Transient {
                    status: Some(500),
                    message: "500 Internal Server Error".into(),
                }),
                _ => Ok(ChatCompletionSuccess {
                    content: r#"```json
{"background_problem": "Solved after retry", "core_conclusion": "Works"}
```"#
                    .into(),
                    prompt_tokens: 120,
                    completion_tokens: 60,
                    thinking_protected: true,
                }),
            }
        }));

        let runtime = BatchRuntimeRegistry::new();
        let snap = execute_batch_pipeline(
            db.clone(),
            runtime,
            llm.clone(),
            Arc::new(DummyEasyScholar),
            EasyScholarRateLimiter::with_interval_ms(0),
            Arc::new(NoopBatchEventSink),
            base_config(&pid, "Qwen/Qwen3-32B", 1),
        )
        .await
        .unwrap();

        assert_eq!(snap.status, "completed");
        assert_eq!(snap.succeeded_count, 1);
        assert_eq!(snap.failed_count, 0);
        assert_eq!(snap.total_prompt_tokens, 120);
        assert_eq!(snap.total_completion_tokens, 60);
        assert_eq!(llm.call_count(), 3);

        // Verify attempts == 3 and Tier-2 fenced JSON was parsed cleanly
        let pid_q = pid.clone();
        let papers = db
            .run(move |c| projects::list_project_papers(c, &pid_q, Default::default()))
            .await
            .unwrap();
        let paper_id = papers[0].paper_id.clone();
        let pid_d = pid.clone();
        let detail = db
            .run(move |c| get_paper_analysis_detail(c, &pid_d, &paper_id))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(detail.attempts, 3);
        assert_eq!(detail.status, "succeeded");
        assert_eq!(
            detail.structured_json.unwrap()["core_conclusion"],
            json!("Works")
        );
    }

    #[tokio::test]
    async fn circuit_breaks_immediately_on_401_or_30001_leaving_remaining_untouched() {
        let db = Database::open_in_memory().unwrap();
        let pid = create_project_with_papers(
            &db,
            "Circuit Break Test",
            vec![
                sample_paper("201", "P1", Some("Abs 1")),
                sample_paper("202", "P2", Some("Abs 2")),
                sample_paper("203", "P3", Some("Abs 3")),
                sample_paper("204", "P4", Some("Abs 4")),
            ],
        )
        .await;

        let llm = ScriptedLlmClient::new(Box::new(|_idx, _req| {
            Err(LlmCallError::AuthOrQuota {
                code: "INSUFFICIENT_BALANCE".into(),
                message: "30001 balance is insufficient".into(),
            })
        }));

        let runtime = BatchRuntimeRegistry::new();
        let snap = execute_batch_pipeline(
            db.clone(),
            runtime,
            llm.clone(),
            Arc::new(DummyEasyScholar),
            EasyScholarRateLimiter::with_interval_ms(0),
            Arc::new(NoopBatchEventSink),
            base_config(&pid, "deepseek-ai/DeepSeek-V3.2", 1),
        )
        .await
        .unwrap();

        assert_eq!(snap.status, "paused");
        assert_eq!(
            snap.pause_reason.as_deref(),
            Some("auth_or_quota_circuit_break")
        );
        // With concurrency=1, only 1 paper is attempted; the other 3 have 0 calls!
        assert_eq!(llm.call_count(), 1);
        assert_eq!(snap.failed_count, 1);
    }

    #[tokio::test]
    async fn marks_timeout_as_unknown_billed_and_never_auto_retries_on_resume() {
        let db = Database::open_in_memory().unwrap();
        let pid = create_project_with_papers(
            &db,
            "Timeout Test",
            vec![
                sample_paper("301", "Timeout Paper", Some("Abs 301")),
                sample_paper("302", "Good Paper", Some("Abs 302")),
            ],
        )
        .await;

        let llm = ScriptedLlmClient::new(Box::new(|_idx, req| {
            if req.user_prompt.contains("Timeout Paper") {
                Err(LlmCallError::Timeout {
                    message: "timeout 30s".into(),
                })
            } else {
                Ok(ChatCompletionSuccess {
                    content: r#"{"core_conclusion": "OK"}"#.into(),
                    prompt_tokens: 50,
                    completion_tokens: 20,
                    thinking_protected: false,
                })
            }
        }));

        let runtime = BatchRuntimeRegistry::new();
        let snap1 = execute_batch_pipeline(
            db.clone(),
            runtime.clone(),
            llm.clone(),
            Arc::new(DummyEasyScholar),
            EasyScholarRateLimiter::with_interval_ms(0),
            Arc::new(NoopBatchEventSink),
            base_config(&pid, "Qwen/Qwen2.5-7B-Instruct", 1),
        )
        .await
        .unwrap();

        assert_eq!(snap1.unknown_billed_count, 1);
        assert_eq!(snap1.succeeded_count, 1);
        assert_eq!(llm.call_count(), 2); // No auto-retry on timeout!

        // Resuming PendingOnly MUST NOT silently re-run unknown_billed paper!
        let snap2 = execute_batch_pipeline(
            db.clone(),
            runtime.clone(),
            llm.clone(),
            Arc::new(DummyEasyScholar),
            EasyScholarRateLimiter::with_interval_ms(0),
            Arc::new(NoopBatchEventSink),
            base_config(&pid, "Qwen/Qwen2.5-7B-Instruct", 1),
        )
        .await
        .unwrap();
        assert_eq!(snap2.unknown_billed_count, 1);
        assert_eq!(llm.call_count(), 2, "must not auto-retry unknown_billed");

        // Explicit retry_failed(include_unknown_billed=true) DOES rerun it
        let ok_llm = ScriptedLlmClient::new(Box::new(|_, _| {
            Ok(ChatCompletionSuccess {
                content: r#"{"core_conclusion": "Recovered manually"}"#.into(),
                prompt_tokens: 40,
                completion_tokens: 25,
                thinking_protected: false,
            })
        }));
        let mut retry_cfg = base_config(&pid, "Qwen/Qwen2.5-7B-Instruct", 1);
        retry_cfg.mode = BatchTargetMode::RetryFailed {
            include_unknown_billed: true,
        };
        let snap3 = execute_batch_pipeline(
            db.clone(),
            runtime,
            ok_llm.clone(),
            Arc::new(DummyEasyScholar),
            EasyScholarRateLimiter::with_interval_ms(0),
            Arc::new(NoopBatchEventSink),
            retry_cfg,
        )
        .await
        .unwrap();
        assert_eq!(ok_llm.call_count(), 1);
        assert_eq!(snap3.succeeded_count, 2);
        assert_eq!(snap3.unknown_billed_count, 0);
    }

    #[tokio::test]
    async fn reuses_cross_project_cache_and_isolates_single_paper_force_rerun() {
        let db = Database::open_in_memory().unwrap();
        let pid_a = create_project_with_papers(
            &db,
            "Project A",
            vec![sample_paper("401", "Shared Paper", None)], // Also tests no-abstract fallback!
        )
        .await;

        let llm_a = ScriptedLlmClient::new(Box::new(|_, req| {
            // Confirm no-abstract bibliographic fallback text is present
            assert!(req.user_prompt.contains("未提供摘要"));
            Ok(ChatCompletionSuccess {
                content: r#"{"core_conclusion": "Original Project A Output"}"#.into(),
                prompt_tokens: 80,
                completion_tokens: 30,
                thinking_protected: false,
            })
        }));

        let runtime = BatchRuntimeRegistry::new();
        execute_batch_pipeline(
            db.clone(),
            runtime.clone(),
            llm_a.clone(),
            Arc::new(DummyEasyScholar),
            EasyScholarRateLimiter::with_interval_ms(0),
            Arc::new(NoopBatchEventSink),
            base_config(&pid_a, "Qwen/Qwen2.5-7B-Instruct", 1),
        )
        .await
        .unwrap();
        assert_eq!(llm_a.call_count(), 1);

        // Create Project B containing the exact same paper
        let pid_b = create_project_with_papers(
            &db,
            "Project B",
            vec![sample_paper("401", "Shared Paper", None)],
        )
        .await;

        let llm_b_zero = ScriptedLlmClient::new(Box::new(|_, _| {
            panic!("Project B should hit cross-project cache with 0 LLM calls!");
        }));

        let snap_b = execute_batch_pipeline(
            db.clone(),
            runtime.clone(),
            llm_b_zero.clone(),
            Arc::new(DummyEasyScholar),
            EasyScholarRateLimiter::with_interval_ms(0),
            Arc::new(NoopBatchEventSink),
            base_config(&pid_b, "Qwen/Qwen2.5-7B-Instruct", 1),
        )
        .await
        .unwrap();
        assert_eq!(snap_b.cached_count, 1);
        assert_eq!(llm_b_zero.call_count(), 0);

        // Force single-paper rerun in Project B -> must NOT overwrite Project A's snapshot!
        let pid_b_list = pid_b.clone();
        let papers_b = db
            .run(move |c| projects::list_project_papers(c, &pid_b_list, Default::default()))
            .await
            .unwrap();
        let shared_paper_id = papers_b[0].paper_id.clone();

        let llm_b_rerun = ScriptedLlmClient::new(Box::new(|_, _| {
            Ok(ChatCompletionSuccess {
                content: r#"{"core_conclusion": "Fresh Project B Rerun"}"#.into(),
                prompt_tokens: 90,
                completion_tokens: 35,
                thinking_protected: false,
            })
        }));
        let mut rerun_cfg = base_config(&pid_b, "Qwen/Qwen2.5-7B-Instruct", 1);
        rerun_cfg.mode = BatchTargetMode::ForceSinglePaper(shared_paper_id.clone());
        execute_batch_pipeline(
            db.clone(),
            runtime,
            llm_b_rerun.clone(),
            Arc::new(DummyEasyScholar),
            EasyScholarRateLimiter::with_interval_ms(0),
            Arc::new(NoopBatchEventSink),
            rerun_cfg,
        )
        .await
        .unwrap();
        assert_eq!(llm_b_rerun.call_count(), 1);

        let sp1 = shared_paper_id.clone();
        let sp2 = shared_paper_id.clone();
        let pa = pid_a.clone();
        let pb = pid_b.clone();
        let detail_a = db
            .run(move |c| get_paper_analysis_detail(c, &pa, &sp1))
            .await
            .unwrap()
            .unwrap();
        let detail_b = db
            .run(move |c| get_paper_analysis_detail(c, &pb, &sp2))
            .await
            .unwrap()
            .unwrap();

        assert_ne!(detail_a.id, detail_b.id);
        assert_eq!(
            detail_a.structured_json.unwrap()["core_conclusion"],
            json!("Original Project A Output")
        );
        assert_eq!(
            detail_b.structured_json.unwrap()["core_conclusion"],
            json!("Fresh Project B Rerun")
        );
    }

    #[tokio::test]
    async fn recovers_crashed_running_project_and_inflight_analysis_without_double_billing() {
        let db = Database::open_in_memory().unwrap();
        let pid = create_project_with_papers(
            &db,
            "Crash Recovery Test",
            vec![
                sample_paper("501", "Done Paper", Some("Abs 501")),
                sample_paper("502", "Inflight Crash Paper", Some("Abs 502")),
                sample_paper("503", "Unstarted Paper", Some("Abs 503")),
            ],
        )
        .await;

        let pid_setup = pid.clone();
        db.run(move |conn| {
            let proj = projects::get_project_summary(conn, &pid_setup)?;
            let tpl_id = proj.template_id.unwrap();
            let tpl_ver = proj.template_version.unwrap();
            let papers = projects::list_project_papers(conn, &pid_setup, Default::default())?;
            let now = now_ms();

            // Simulate state right at crash:
            // Project was 'running', p1 succeeded, p2 was 'running' (in-flight), p3 untouched
            conn.execute(
                "UPDATE projects SET status = 'running' WHERE id = ?1",
                params![pid_setup],
            )?;

            let p1 = papers.iter().find(|p| p.title == "Done Paper").unwrap();
            let a1 = new_id();
            conn.execute(
                "INSERT INTO analysis_results (id, paper_id, project_id, template_id, template_version, model_id, status, attempts, structured_json, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, 'm1', 'succeeded', 1, '{\"core_conclusion\":\"ok\"}', ?6, ?6)",
                params![a1, p1.paper_id, pid_setup, tpl_id, tpl_ver, now],
            )?;
            conn.execute(
                "UPDATE project_papers SET active_analysis_id = ?2 WHERE id = ?1",
                params![p1.project_paper_id, a1],
            )?;

            let p2 = papers.iter().find(|p| p.title == "Inflight Crash Paper").unwrap();
            let a2 = new_id();
            conn.execute(
                "INSERT INTO analysis_results (id, paper_id, project_id, template_id, template_version, model_id, status, attempts, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, 'm1', 'running', 1, ?6, ?6)",
                params![a2, p2.paper_id, pid_setup, tpl_id, tpl_ver, now],
            )?;
            conn.execute(
                "UPDATE project_papers SET active_analysis_id = ?2 WHERE id = ?1",
                params![p2.project_paper_id, a2],
            )?;
            Ok(())
        })
        .await
        .unwrap();

        // Simulate app restart self-healing
        let (rec_proj, rec_ana) = db
            .run(recover_interrupted_batch_runs)
            .await
            .unwrap();
        assert_eq!(rec_proj, 1);
        assert_eq!(rec_ana, 1);

        let pid_check = pid.clone();
        let proj_after = db
            .run(move |c| projects::get_project_summary(c, &pid_check))
            .await
            .unwrap();
        assert_eq!(proj_after.status, "paused");
        assert_eq!(proj_after.pause_reason.as_deref(), Some("app_restarted"));

        // Now user explicitly clicks "Resume": must ONLY run p3 ("Unstarted Paper"),
        // skipping p1 (succeeded) AND skipping p2 (unknown_billed)!
        let llm = ScriptedLlmClient::new(Box::new(|_, req| {
            assert!(
                req.user_prompt.contains("Unstarted Paper"),
                "only unstarted paper should be dispatched on resume"
            );
            Ok(ChatCompletionSuccess {
                content: r#"{"core_conclusion": "Finished after resume"}"#.into(),
                prompt_tokens: 60,
                completion_tokens: 20,
                thinking_protected: false,
            })
        }));

        let runtime = BatchRuntimeRegistry::new();
        let snap = execute_batch_pipeline(
            db.clone(),
            runtime,
            llm.clone(),
            Arc::new(DummyEasyScholar),
            EasyScholarRateLimiter::with_interval_ms(0),
            Arc::new(NoopBatchEventSink),
            base_config(&pid, "Qwen/Qwen2.5-7B-Instruct", 2),
        )
        .await
        .unwrap();

        assert_eq!(llm.call_count(), 1);
        assert_eq!(snap.succeeded_count, 2);
        assert_eq!(snap.unknown_billed_count, 1);
    }

    #[tokio::test]
    async fn joint_translation_and_analysis_extracts_cleanly_enforces_max_tokens_and_null_without_abstract() {
        let db = Database::open_in_memory().unwrap();
        let pid = create_project_with_papers(
            &db,
            "Joint Translation Test",
            vec![
                sample_paper(
                    "601",
                    "Deep Learning in Oncology",
                    Some("We evaluated a multimodal model across 500 patients."),
                ),
                sample_paper("602", "Title Only Study Without Abstract", None),
            ],
        )
        .await;

        // Verify prepare_batch_analysis accounts for translation output tokens
        let pid_prep = pid.clone();
        let (prep_with, prep_without) = db
            .run(move |conn| {
                let with = prepare_batch_analysis(
                    conn,
                    &pid_prep,
                    true,
                    false,
                    &BatchAnalysisOptions {
                        include_translation: Some(true),
                        ..Default::default()
                    },
                )?;
                let without = prepare_batch_analysis(
                    conn,
                    &pid_prep,
                    true,
                    false,
                    &BatchAnalysisOptions {
                        include_translation: Some(false),
                        ..Default::default()
                    },
                )?;
                Ok((with, without))
            })
            .await
            .unwrap();
        assert!(prep_with.include_translation);
        assert!(
            prep_with.estimated_completion_tokens > prep_without.estimated_completion_tokens,
            "translation enabled must increase estimated completion tokens"
        );

        let llm = ScriptedLlmClient::new(Box::new(|_, req| {
            assert!(
                req.max_tokens >= 4096,
                "max_tokens must be >= 4096 when translation is enabled"
            );
            assert!(req.system_prompt.contains("title_zh"));
            assert!(req.system_prompt.contains("abstract_zh"));

            if req.user_prompt.contains("Deep Learning in Oncology") {
                Ok(ChatCompletionSuccess {
                    content: r#"{
                        "title_zh": "深度学习在肿瘤学中的应用",
                        "abstract_zh": "我们在 500 例患者中评估了多模态模型。",
                        "core_conclusion": "多模态模型显著提升预测精度"
                    }"#
                    .into(),
                    prompt_tokens: 200,
                    completion_tokens: 180,
                    thinking_protected: false,
                })
            } else {
                // Even if an LLM hallucinates an abstract_zh for a paper without abstract,
                // our parser must enforce abstract_zh = None!
                Ok(ChatCompletionSuccess {
                    content: r#"{
                        "title_zh": "仅含标题的无摘要研究",
                        "abstract_zh": "不应保留的臆造摘要",
                        "core_conclusion": null
                    }"#
                    .into(),
                    prompt_tokens: 150,
                    completion_tokens: 90,
                    thinking_protected: false,
                })
            }
        }));

        let runtime = BatchRuntimeRegistry::new();
        let snap = execute_batch_pipeline(
            db.clone(),
            runtime,
            llm.clone(),
            Arc::new(DummyEasyScholar),
            EasyScholarRateLimiter::with_interval_ms(0),
            Arc::new(NoopBatchEventSink),
            base_config(&pid, "Qwen/Qwen2.5-7B-Instruct", 2),
        )
        .await
        .unwrap();
        assert_eq!(snap.succeeded_count, 2);

        let pid_check = pid.clone();
        let papers = db
            .run(move |c| projects::list_project_papers(c, &pid_check, Default::default()))
            .await
            .unwrap();
        let p_with_abs = papers
            .iter()
            .find(|p| p.pmid.as_deref() == Some("601"))
            .unwrap()
            .paper_id
            .clone();
        let p_no_abs = papers
            .iter()
            .find(|p| p.pmid.as_deref() == Some("602"))
            .unwrap()
            .paper_id
            .clone();

        let (pa, pb) = (pid.clone(), pid.clone());
        let d_with = db
            .run(move |c| get_paper_analysis_detail(c, &pa, &p_with_abs))
            .await
            .unwrap()
            .unwrap();
        let d_no = db
            .run(move |c| get_paper_analysis_detail(c, &pb, &p_no_abs))
            .await
            .unwrap()
            .unwrap();

        assert_eq!(d_with.title_zh.as_deref(), Some("深度学习在肿瘤学中的应用"));
        assert_eq!(
            d_with.abstract_zh.as_deref(),
            Some("我们在 500 例患者中评估了多模态模型。")
        );
        let sj_with = d_with.structured_json.unwrap();
        assert_eq!(sj_with["core_conclusion"], json!("多模态模型显著提升预测精度"));
        assert!(
            sj_with.get("title_zh").is_none() && sj_with.get("abstract_zh").is_none(),
            "reserved translation keys must be stripped from structured_json"
        );

        assert_eq!(d_no.title_zh.as_deref(), Some("仅含标题的无摘要研究"));
        assert!(
            d_no.abstract_zh.is_none(),
            "paper without abstract must have abstract_zh == None"
        );
        let sj_no = d_no.structured_json.unwrap();
        assert!(sj_no.get("title_zh").is_none() && sj_no.get("abstract_zh").is_none());
    }

    #[tokio::test]
    async fn h1_manual_only_paper_still_runs_ai_batch_and_merges_user_manual_edits() {
        let db = Database::open_in_memory().unwrap();
        let pid = create_project_with_papers(
            &db,
            "H1 Merge Test",
            vec![sample_paper("701", "Manual First Paper", Some("Original abstract"))],
        )
        .await;

        let pid_p = pid.clone();
        let paper_id = db
            .run(move |c| {
                let rows = projects::list_project_papers(c, &pid_p, Default::default())?;
                let paper_id = rows[0].paper_id.clone();
                crate::review::save_paper_analysis_edits(
                    c,
                    &pid_p,
                    &paper_id,
                    Some(json!({ "core_conclusion": "用户手填结论" })),
                    Some("用户手填标题译文".into()),
                    None,
                )?;
                Ok(paper_id)
            })
            .await
            .unwrap();

        // prepare_batch_analysis MUST treat manual_only as pending_to_run = 1, already_succeeded = 0
        let pid_prep = pid.clone();
        let prep = db
            .run(move |c| prepare_batch_analysis(c, &pid_prep, true, false, &Default::default()))
            .await
            .unwrap();
        assert_eq!(prep.already_succeeded, 0);
        assert_eq!(prep.pending_to_run, 1);

        // Run batch analysis -> LLM must be called AND user's manual edits preserved alongside AI output!
        let llm = ScriptedLlmClient::new(Box::new(|_, _| {
            Ok(ChatCompletionSuccess {
                content: r#"{"title_zh":"AI标题译文","abstract_zh":"AI摘要译文","background_problem":"AI提取背景","core_conclusion":"AI结论"}"#.into(),
                prompt_tokens: 100,
                completion_tokens: 80,
                thinking_protected: false,
            })
        }));

        let runtime = BatchRuntimeRegistry::new();
        let snap = execute_batch_pipeline(
            db.clone(),
            runtime,
            llm.clone(),
            Arc::new(DummyEasyScholar),
            EasyScholarRateLimiter::with_interval_ms(0),
            Arc::new(NoopBatchEventSink),
            base_config(&pid, "Qwen/Qwen2.5-7B-Instruct", 1),
        )
        .await
        .unwrap();

        assert_eq!(llm.call_count(), 1);
        assert_eq!(snap.succeeded_count, 1);
        assert_eq!(snap.run_queue_total, 1);
        assert_eq!(snap.run_queue_done, 1);
        assert_eq!(snap.project_total_papers, 1);
        assert_eq!(snap.project_succeeded_total, 1);

        let pid_d = pid.clone();
        let detail = db
            .run(move |c| get_paper_analysis_detail(c, &pid_d, &paper_id))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(detail.status, "succeeded");
        assert!(detail.has_manual_edits);
        assert_eq!(detail.ai_title_zh.as_deref(), Some("AI标题译文"));
        assert_eq!(detail.ai_abstract_zh.as_deref(), Some("AI摘要译文"));
        assert_eq!(detail.edited_title_zh.as_deref(), Some("用户手填标题译文"));
        assert_eq!(detail.title_zh.as_deref(), Some("用户手填标题译文"));
        assert_eq!(detail.abstract_zh.as_deref(), Some("AI摘要译文"));
        assert_eq!(
            detail.structured_json.as_ref().unwrap()["background_problem"],
            json!("AI提取背景")
        );
        assert_eq!(
            detail.edited_json.as_ref().unwrap()["core_conclusion"],
            json!("用户手填结论")
        );
    }

    #[tokio::test]
    async fn h6_force_rerun_failure_preserves_prior_succeeded_result_and_manual_edits() {
        let db = Database::open_in_memory().unwrap();
        let pid = create_project_with_papers(
            &db,
            "H6 Preserve Test",
            vec![sample_paper("801", "Protected Paper", Some("Abstract 801"))],
        )
        .await;

        // First run succeeds without translation
        let llm_ok = ScriptedLlmClient::new(Box::new(|_, _| {
            Ok(ChatCompletionSuccess {
                content: r#"{"core_conclusion":"Initial AI Value"}"#.into(),
                prompt_tokens: 80,
                completion_tokens: 40,
                thinking_protected: false,
            })
        }));
        let mut cfg1 = base_config(&pid, "Qwen/Qwen2.5-7B-Instruct", 1);
        cfg1.include_translation = false;
        let runtime = BatchRuntimeRegistry::new();
        execute_batch_pipeline(
            db.clone(),
            runtime.clone(),
            llm_ok,
            Arc::new(DummyEasyScholar),
            EasyScholarRateLimiter::with_interval_ms(0),
            Arc::new(NoopBatchEventSink),
            cfg1,
        )
        .await
        .unwrap();

        // Add a manual edit + manual title translation on this succeeded row
        let pid_edit = pid.clone();
        let paper_id = db
            .run(move |c| {
                let p = projects::list_project_papers(c, &pid_edit, Default::default())?[0]
                    .paper_id
                    .clone();
                crate::review::save_paper_analysis_edits(
                    c,
                    &pid_edit,
                    &p,
                    Some(json!({ "core_conclusion": "珍贵人工修订" })),
                    Some("人工手填标题译文".into()),
                    None,
                )?;
                Ok(p)
            })
            .await
            .unwrap();

        // H6: missing_translation_count must see edited_title_zh and count 0 missing!
        let pid_prep = pid.clone();
        let prep = db
            .run(move |c| {
                prepare_batch_analysis(
                    c,
                    &pid_prep,
                    true,
                    false,
                    &BatchAnalysisOptions {
                        include_translation: Some(true),
                        ..Default::default()
                    },
                )
            })
            .await
            .unwrap();
        assert_eq!(prep.missing_translation_count, 0);

        let pid_before = pid.clone();
        let paper_before = paper_id.clone();
        let before = db
            .run(move |c| get_paper_analysis_detail(c, &pid_before, &paper_before))
            .await
            .unwrap()
            .unwrap();

        // Now force single-paper rerun that FAILS with timeout / auth error -> MUST preserve old succeeded row!
        let llm_fail = ScriptedLlmClient::new(Box::new(|_, _| {
            Err(LlmCallError::Timeout {
                message: "simulated 90s timeout".into(),
            })
        }));
        let mut cfg_fail = base_config(&pid, "Qwen/Qwen2.5-7B-Instruct", 1);
        cfg_fail.mode = BatchTargetMode::ForceSinglePaper(paper_id.clone());
        let fail_snap = execute_batch_pipeline(
            db.clone(),
            runtime,
            llm_fail,
            Arc::new(DummyEasyScholar),
            EasyScholarRateLimiter::with_interval_ms(0),
            Arc::new(NoopBatchEventSink),
            cfg_fail,
        )
        .await
        .unwrap();

        // Failure summary records the preserved rerun timeout while succeeded_count stays 1!
        assert_eq!(fail_snap.succeeded_count, 1);
        assert!(
            fail_snap
                .top_failure_reasons
                .iter()
                .any(|f| f.reason.contains("重跑超时")),
            "expected rerun failure in top_failure_reasons, got {:?}",
            fail_snap.top_failure_reasons
        );

        // Active analysis ID, AI extraction, and manual edits are 100% preserved!
        let pid_after = pid.clone();
        let paper_after = paper_id.clone();
        let after = db
            .run(move |c| get_paper_analysis_detail(c, &pid_after, &paper_after))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(after.id, before.id);
        assert_eq!(after.status, "succeeded");
        assert_eq!(
            after.edited_json.as_ref().unwrap()["core_conclusion"],
            json!("珍贵人工修订")
        );
        assert_eq!(after.title_zh.as_deref(), Some("人工手填标题译文"));
    }

    #[tokio::test]
    async fn m2_stage1_emits_per_journal_progress_and_cancel_intercepts_stage2() {
        let db = Database::open_in_memory().unwrap();
        let pid = create_project_with_papers(
            &db,
            "M2 Stage 1 Cancel Test",
            vec![
                sample_paper("901", "Journal A Paper", Some("Abstract A")),
                PaperCandidate {
                    journal_full: Some("The Lancet (London, England)".into()),
                    journal_abbr: Some("Lancet".into()),
                    ..sample_paper("902", "Journal B Paper", Some("Abstract B"))
                },
            ],
        )
        .await;

        struct RecordingSink {
            metrics_events: Mutex<Vec<(usize, usize)>>,
        }
        impl BatchEventSink for RecordingSink {
            fn emit_progress(&self, snapshot: &BatchProgressSnapshot) {
                if snapshot.active_stage == "metrics" && snapshot.metrics_total > 0 {
                    self.metrics_events
                        .lock()
                        .unwrap()
                        .push((snapshot.metrics_done, snapshot.metrics_total));
                }
            }
            fn emit_log(&self, _project_id: &str, _entry: &BatchLogEntry) {}
            fn emit_state(&self, _snapshot: &BatchProgressSnapshot) {}
        }

        // EasyScholar client that cancels the batch run on the first journal call!
        struct CancellingEasyScholar {
            runtime: BatchRuntimeRegistry,
            project_id: String,
        }
        #[async_trait]
        impl EasyScholarClient for CancellingEasyScholar {
            async fn fetch_publication_rank(&self, _j: &str, _k: &str) -> AppResult<Value> {
                self.runtime.pause_project(&self.project_id, "user_paused");
                Ok(json!({ "code": 200, "data": { "officialRank": { "all": { "sciif": "25.0" } } } }))
            }
        }

        let llm_must_not_run = ScriptedLlmClient::new(Box::new(|_, _| {
            panic!("Stage 2 LLM MUST NOT execute when paused during Stage 1!");
        }));

        let runtime = BatchRuntimeRegistry::new();
        let sink = Arc::new(RecordingSink {
            metrics_events: Mutex::new(Vec::new()),
        });
        let mut cfg = base_config(&pid, "Qwen/Qwen2.5-7B-Instruct", 1);
        cfg.include_easyscholar = true;
        cfg.easyscholar_key = Some("es-key-test".into());

        let snap = execute_batch_pipeline(
            db.clone(),
            runtime.clone(),
            llm_must_not_run.clone(),
            Arc::new(CancellingEasyScholar {
                runtime,
                project_id: pid.clone(),
            }),
            EasyScholarRateLimiter::with_interval_ms(0),
            sink.clone(),
            cfg,
        )
        .await
        .unwrap();

        assert_eq!(snap.status, "paused");
        assert_eq!(snap.pause_reason.as_deref(), Some("user_paused"));
        assert_eq!(llm_must_not_run.call_count(), 0);
        assert!(
            !sink.metrics_events.lock().unwrap().is_empty(),
            "Stage 1 must emit per-journal progress updates"
        );
    }

    #[tokio::test]
    async fn m11_separates_cny_and_usd_costs_and_m13_blocks_disabled_provider_in_prepare() {
        let db = Database::open_in_memory().unwrap();
        let pid = create_project_with_papers(
            &db,
            "M11 M13 Test",
            vec![
                sample_paper("1001", "CNY Paper", Some("Abstract 1")),
                sample_paper("1002", "USD Paper", Some("Abstract 2")),
            ],
        )
        .await;

        let runtime = BatchRuntimeRegistry::new();
        let llm = ScriptedLlmClient::new(Box::new(|_, _| {
            Ok(ChatCompletionSuccess {
                content: r#"{"core_conclusion":"OK"}"#.into(),
                prompt_tokens: 1_000_000,
                completion_tokens: 0,
                thinking_protected: false,
            })
        }));

        // Run paper 1 with CNY pricing (2.0 CNY / 1M)
        let pid_list = pid.clone();
        let papers = db
            .run(move |c| projects::list_project_papers(c, &pid_list, Default::default()))
            .await
            .unwrap();
        let p1_id = papers.iter().find(|p| p.pmid.as_deref() == Some("1001")).unwrap().paper_id.clone();
        let p2_id = papers.iter().find(|p| p.pmid.as_deref() == Some("1002")).unwrap().paper_id.clone();

        let mut cfg_cny = base_config(&pid, "deepseek-chat", 1);
        cfg_cny.mode = BatchTargetMode::ForceSinglePaper(p1_id);
        cfg_cny.model_pricing = Some(ModelPricing::cny(2.0, 0.0));
        execute_batch_pipeline(
            db.clone(),
            runtime.clone(),
            llm.clone(),
            Arc::new(DummyEasyScholar),
            EasyScholarRateLimiter::with_interval_ms(0),
            Arc::new(NoopBatchEventSink),
            cfg_cny,
        )
        .await
        .unwrap();

        // Run paper 2 with USD pricing (5.0 USD / 1M)
        let mut cfg_usd = base_config(&pid, "gpt-4o", 1);
        cfg_usd.mode = BatchTargetMode::ForceSinglePaper(p2_id);
        cfg_usd.model_pricing = Some(ModelPricing {
            input_per_million: 5.0,
            output_per_million: 0.0,
            currency: "USD".into(),
            is_free: false,
        });
        let snap = execute_batch_pipeline(
            db.clone(),
            runtime,
            llm,
            Arc::new(DummyEasyScholar),
            EasyScholarRateLimiter::with_interval_ms(0),
            Arc::new(NoopBatchEventSink),
            cfg_usd,
        )
        .await
        .unwrap();

        assert!((snap.cost_by_currency.get("CNY").copied().unwrap_or(0.0) - 2.0).abs() < 1e-6);
        assert!((snap.cost_by_currency.get("USD").copied().unwrap_or(0.0) - 5.0).abs() < 1e-6);

        let pid_detail = pid.clone();
        let detail = db
            .run(move |c| projects::get_project_detail(c, &pid_detail))
            .await
            .unwrap();
        assert!((detail.cost_by_currency.get("CNY").copied().unwrap_or(0.0) - 2.0).abs() < 1e-6);
        assert!((detail.cost_by_currency.get("USD").copied().unwrap_or(0.0) - 5.0).abs() < 1e-6);

        // M13: Disabled provider bound to batch slot -> prepare_batch_analysis reports can_start = false!
        let pid_m13 = pid.clone();
        let prep_disabled = db
            .run(move |conn| {
                let prov = repo::upsert_provider(
                    conn,
                    repo::UpsertProviderParams {
                        id: None,
                        preset: "openai".into(),
                        name: "已停用测试商".into(),
                        base_url: "https://api.openai.com/v1".into(),
                        supports_models_api: true,
                        enabled_models: vec!["gpt-4o-mini".into()],
                        manual_models: vec![],
                        model_pricing: HashMap::new(),
                        is_enabled: false,
                        sort_order: None,
                    },
                )?;
                repo::save_app_settings_patch(
                    conn,
                    repo::SettingsPatch {
                        query_generation_slot: None,
                        batch_analysis_slot: Some(Some(crate::models::ModelSlot {
                            provider_id: prov.id.clone(),
                            model_id: "gpt-4o-mini".into(),
                        })),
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
                )?;
                assert!(repo::ensure_provider_enabled(&prov, "测试").is_err());
                prepare_batch_analysis(conn, &pid_m13, true, false, &Default::default())
            })
            .await
            .unwrap();
        assert!(!prep_disabled.can_start);
        assert!(prep_disabled
            .checks
            .iter()
            .any(|c| c.key == "model_slot" && !c.ok && c.detail.contains("已停用")));
    }
}
