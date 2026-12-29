use std::cmp::Ordering;
use std::collections::HashMap;

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{Map, Value};

use crate::batch::get_paper_analysis_detail;
use crate::db::{new_id, now_ms};
use crate::easyscholar::get_project_journal_metrics_map;
use crate::error::{AppError, AppResult};
use crate::models::{
    AnalysisDetailDto, ProjectPaperFilter, ReviewPaperRowDto, ScreeningUpdateResult,
};
use crate::projects;

fn validate_screening_status(status: &str) -> AppResult<&str> {
    match status.trim() {
        "unreviewed" => Ok("unreviewed"),
        "include" => Ok("include"),
        "exclude" => Ok("exclude"),
        "maybe" => Ok("maybe"),
        other => Err(AppError::Validation(format!(
            "无效的初筛状态：{other}（仅支持 unreviewed/include/exclude/maybe）"
        ))),
    }
}

pub fn update_paper_screening(
    conn: &mut Connection,
    project_id: &str,
    paper_ids: &[String],
    screening_status: &str,
    screening_note: Option<String>,
) -> AppResult<ScreeningUpdateResult> {
    let status = validate_screening_status(screening_status)?;
    if paper_ids.is_empty() {
        return Err(AppError::Validation("请至少选择一篇文献".into()));
    }

    let now = now_ms();
    let tx = conn.transaction()?;
    let mut updated_count = 0usize;

    for pid in paper_ids {
        let affected = if let Some(ref note) = screening_note {
            let trimmed = note.trim();
            let note_val = if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            };
            tx.execute(
                r#"
                UPDATE project_papers
                SET screening_status = ?3,
                    screening_note = ?4,
                    updated_at = ?5
                WHERE project_id = ?1 AND paper_id = ?2 AND deleted_at IS NULL
                "#,
                params![project_id, pid, status, note_val, now],
            )?
        } else {
            tx.execute(
                r#"
                UPDATE project_papers
                SET screening_status = ?3,
                    updated_at = ?4
                WHERE project_id = ?1 AND paper_id = ?2 AND deleted_at IS NULL
                "#,
                params![project_id, pid, status, now],
            )?
        };
        updated_count += affected;
    }

    tx.execute(
        "UPDATE projects SET updated_at = ?2 WHERE id = ?1 AND deleted_at IS NULL",
        params![project_id, now],
    )?;

    let (include_count, exclude_count, maybe_count, unreviewed_count): (i64, i64, i64, i64) = tx
        .query_row(
            r#"
            SELECT
                COALESCE(SUM(CASE WHEN screening_status = 'include' THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN screening_status = 'exclude' THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN screening_status = 'maybe' THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN screening_status = 'unreviewed' THEN 1 ELSE 0 END), 0)
            FROM project_papers
            WHERE project_id = ?1 AND deleted_at IS NULL
            "#,
            params![project_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )?;

    tx.commit()?;

    Ok(ScreeningUpdateResult {
        updated_count,
        include_count,
        exclude_count,
        maybe_count,
        unreviewed_count,
    })
}

/// Saves manual field edits (`edited_json`) and/or translation edits (`edited_title_zh`,
/// `edited_abstract_zh`) with strict Copy-on-Write isolation:
/// - For `edited_title_zh` / `edited_abstract_zh`:
///   - `None` leaves the existing value unchanged;
///   - `Some("")` (or whitespace) clears the manual override (reverting to AI original);
///   - `Some(non_empty)` saves the trimmed manual translation.
/// - If no `active_analysis_id` exists, creates a project-owned manual row.
/// - If `active_analysis_id` points to a cross-project reused row (`reused_from_cache == 1`
///   or `analysis_results.project_id != project_id`), clones a brand-new row owned by
///   `project_id`, writes edits to the clone, and switches ONLY this project's
///   `active_analysis_id` so other projects' snapshots are never mutated.
/// - If already owned by this project, updates in place.
pub fn save_paper_analysis_edits(
    conn: &mut Connection,
    project_id: &str,
    paper_id: &str,
    edited_json: Option<Value>,
    edited_title_zh: Option<String>,
    edited_abstract_zh: Option<String>,
) -> AppResult<AnalysisDetailDto> {
    let edited_str = match edited_json {
        Some(v) => {
            if !v.is_object() {
                return Err(AppError::Validation("人工修订数据必须为 JSON 对象".into()));
            }
            Some(serde_json::to_string(&v)?)
        }
        None => None,
    };
    let title_zh_patch: Option<Option<String>> = edited_title_zh.map(|s| {
        let t = s.trim();
        if t.is_empty() {
            None
        } else {
            Some(t.to_string())
        }
    });
    let abstract_zh_patch: Option<Option<String>> = edited_abstract_zh.map(|s| {
        let t = s.trim();
        if t.is_empty() {
            None
        } else {
            Some(t.to_string())
        }
    });

    let now = now_ms();
    let tx = conn.transaction()?;

    let (pp_id, active_aid, reused_flag): (String, Option<String>, bool) = tx
        .query_row(
            "SELECT id, active_analysis_id, reused_from_cache FROM project_papers WHERE project_id = ?1 AND paper_id = ?2 AND deleted_at IS NULL",
            params![project_id, paper_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get::<_, i64>(2)? != 0)),
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound("当前项目中未找到该文献".into()))?;

    let (proj_tpl_id, proj_tpl_ver): (Option<String>, Option<i64>) = tx.query_row(
        "SELECT template_id, template_version FROM projects WHERE id = ?1 AND deleted_at IS NULL",
        params![project_id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;

    match active_aid {
        None => {
            let tpl_id = proj_tpl_id
                .ok_or_else(|| AppError::Validation("该项目尚未绑定模板，无法保存人工修订".into()))?;
            let tpl_ver = proj_tpl_ver.unwrap_or(1);
            let new_aid = new_id();
            let final_title_zh = title_zh_patch.flatten();
            let final_abstract_zh = abstract_zh_patch.flatten();
            // H1: Save manual edits on an unanalyzed paper as `manual_only` (NEVER `succeeded`),
            // so batch AI analysis still runs this paper and cross-project cache never picks it up.
            tx.execute(
                r#"
                INSERT INTO analysis_results (
                    id, paper_id, project_id, template_id, template_version,
                    provider_id, model_id, status, attempts,
                    raw_response, structured_json, edited_json,
                    edited_title_zh, edited_abstract_zh,
                    prompt_tokens, completion_tokens, estimated_cost_usd,
                    created_at, updated_at, deleted_at
                )
                VALUES (?1, ?2, ?3, ?4, ?5, 'manual', 'manual', 'manual_only', 0, NULL, NULL, ?6, ?7, ?8, 0, 0, 0.0, ?9, ?9, NULL)
                "#,
                params![
                    new_aid,
                    paper_id,
                    project_id,
                    tpl_id,
                    tpl_ver,
                    edited_str,
                    final_title_zh,
                    final_abstract_zh,
                    now
                ],
            )?;
            tx.execute(
                "UPDATE project_papers SET active_analysis_id = ?2, reused_from_cache = 0, updated_at = ?3 WHERE id = ?1",
                params![pp_id, new_aid, now],
            )?;
        }
        Some(existing_aid) => {
            let src = tx
                .query_row(
                    r#"
                    SELECT project_id, template_id, template_version, provider_id, model_id,
                           status, attempts, raw_response, structured_json, edited_json,
                           title_zh, abstract_zh, edited_title_zh, edited_abstract_zh,
                           prompt_tokens, completion_tokens, estimated_cost_usd,
                           cost_currency, error_code, error_message
                    FROM analysis_results
                    WHERE id = ?1 AND deleted_at IS NULL
                    "#,
                    params![existing_aid],
                    |r| {
                        Ok((
                            r.get::<_, Option<String>>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, i64>(2)?,
                            r.get::<_, Option<String>>(3)?,
                            r.get::<_, String>(4)?,
                            r.get::<_, String>(5)?,
                            r.get::<_, i64>(6)?,
                            r.get::<_, Option<String>>(7)?,
                            r.get::<_, Option<String>>(8)?,
                            r.get::<_, Option<String>>(9)?,
                            r.get::<_, Option<String>>(10)?,
                            r.get::<_, Option<String>>(11)?,
                            r.get::<_, Option<String>>(12)?,
                            r.get::<_, Option<String>>(13)?,
                            r.get::<_, i64>(14)?,
                            r.get::<_, i64>(15)?,
                            r.get::<_, f64>(16)?,
                            r.get::<_, Option<String>>(17)?,
                            r.get::<_, Option<String>>(18)?,
                            r.get::<_, Option<String>>(19)?,
                        ))
                    },
                )
                .optional()?
                .ok_or_else(|| AppError::NotFound("关联的 AI 分析记录不存在".into()))?;

            let is_shared_or_foreign =
                reused_flag || src.0.as_deref() != Some(project_id);

            // H2: When cloning a cross-project reused row, NEVER inherit source project's private `edited_*`!
            let final_edited_json = if is_shared_or_foreign {
                edited_str
            } else {
                edited_str.or(src.9)
            };
            let final_edited_title_zh = match title_zh_patch {
                Some(v) => v,
                None if is_shared_or_foreign => None,
                None => src.12,
            };
            let final_edited_abstract_zh = match abstract_zh_patch {
                Some(v) => v,
                None if is_shared_or_foreign => None,
                None => src.13,
            };

            if is_shared_or_foreign {
                // Copy-on-Write clone for current project!
                // P1-7: Never duplicate source project's token/cost accounting onto the target project's CoW clone.
                let cloned_aid = new_id();
                tx.execute(
                    r#"
                    INSERT INTO analysis_results (
                        id, paper_id, project_id, template_id, template_version,
                        provider_id, model_id, status, attempts,
                        raw_response, structured_json, edited_json,
                        title_zh, abstract_zh, edited_title_zh, edited_abstract_zh,
                        prompt_tokens, completion_tokens, estimated_cost_usd, cost_currency,
                        error_code, error_message, created_at, updated_at, deleted_at
                    )
                    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, 0, 0, 0.0, NULL, ?17, ?18, ?19, ?19, NULL)
                    "#,
                    params![
                        cloned_aid,
                        paper_id,
                        project_id,
                        src.1,
                        src.2,
                        src.3,
                        src.4,
                        src.5,
                        src.6,
                        src.7,
                        src.8,
                        final_edited_json,
                        src.10,
                        src.11,
                        final_edited_title_zh,
                        final_edited_abstract_zh,
                        src.18,
                        src.19,
                        now,
                    ],
                )?;
                tx.execute(
                    "UPDATE project_papers SET active_analysis_id = ?2, reused_from_cache = 0, updated_at = ?3 WHERE id = ?1",
                    params![pp_id, cloned_aid, now],
                )?;
            } else {
                tx.execute(
                    r#"
                    UPDATE analysis_results
                    SET edited_json = ?2,
                        edited_title_zh = ?3,
                        edited_abstract_zh = ?4,
                        updated_at = ?5
                    WHERE id = ?1
                    "#,
                    params![
                        existing_aid,
                        final_edited_json,
                        final_edited_title_zh,
                        final_edited_abstract_zh,
                        now
                    ],
                )?;
            }
        }
    }

    tx.execute(
        "UPDATE projects SET updated_at = ?2 WHERE id = ?1",
        params![project_id, now],
    )?;
    tx.commit()?;

    get_paper_analysis_detail(conn, project_id, paper_id)?
        .ok_or_else(|| AppError::Internal("保存人工修订后无法读取分析记录".into()))
}

pub fn reset_paper_analysis_edits(
    conn: &mut Connection,
    project_id: &str,
    paper_id: &str,
) -> AppResult<Option<AnalysisDetailDto>> {
    let now = now_ms();
    let tx = conn.transaction()?;

    let pp_row: Option<(String, Option<String>, bool)> = tx
        .query_row(
            "SELECT id, active_analysis_id, reused_from_cache FROM project_papers WHERE project_id = ?1 AND paper_id = ?2 AND deleted_at IS NULL",
            params![project_id, paper_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get::<_, i64>(2)? != 0)),
        )
        .optional()?;

    if let Some((pp_id, Some(aid), reused_flag)) = pp_row {
        let meta: Option<(Option<String>, String, Option<String>)> = tx
            .query_row(
                "SELECT project_id, status, provider_id FROM analysis_results WHERE id = ?1 AND deleted_at IS NULL",
                params![aid],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;

        if let Some((row_proj_id, status, provider_id)) = meta {
            let is_owned = !reused_flag && row_proj_id.as_deref() == Some(project_id);
            // H2: Never mutate a cross-project reused row; safely return AI originals.
            if is_owned {
                if status == "manual_only" || provider_id.as_deref() == Some("manual") {
                    // H1: Unbind and soft-delete empty manual_only row so zero zombie rows remain.
                    tx.execute(
                        r#"
                        UPDATE analysis_results
                        SET edited_json = NULL,
                            edited_title_zh = NULL,
                            edited_abstract_zh = NULL,
                            deleted_at = ?2,
                            updated_at = ?2
                        WHERE id = ?1 AND project_id = ?3
                        "#,
                        params![aid, now, project_id],
                    )?;
                    tx.execute(
                        "UPDATE project_papers SET active_analysis_id = NULL, reused_from_cache = 0, updated_at = ?2 WHERE id = ?1",
                        params![pp_id, now],
                    )?;
                } else {
                    tx.execute(
                        r#"
                        UPDATE analysis_results
                        SET edited_json = NULL,
                            edited_title_zh = NULL,
                            edited_abstract_zh = NULL,
                            updated_at = ?2
                        WHERE id = ?1 AND project_id = ?3
                        "#,
                        params![aid, now, project_id],
                    )?;
                }
                tx.execute(
                    "UPDATE projects SET updated_at = ?2 WHERE id = ?1",
                    params![project_id, now],
                )?;
            }
        }
    }

    tx.commit()?;
    get_paper_analysis_detail(conn, project_id, paper_id)
}

/// Full hydrated row used internally by both review table queries and multi-format exporters.
#[derive(Debug, Clone)]
pub struct HydratedProjectPaper {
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
    pub source_type: String,
    pub source_file: Option<String>,
    pub screening_status: String,
    pub screening_note: Option<String>,
    pub reused_from_cache: bool,
    pub active_analysis_id: Option<String>,
    pub analysis_status: String,
    pub is_edited: bool,
    pub raw_response: Option<String>,
    pub effective_fields: HashMap<String, String>,
    pub title_zh: Option<String>,
    pub abstract_zh: Option<String>,
    pub ai_title_zh: Option<String>,
    pub ai_abstract_zh: Option<String>,
    pub edited_title_zh: Option<String>,
    pub edited_abstract_zh: Option<String>,
    pub impact_factor: Option<f64>,
    pub all_metrics: HashMap<String, String>,
    pub selected_metrics_values: HashMap<String, String>,
    pub created_at: i64,
}

fn json_value_to_display(val: &Value) -> String {
    match val {
        Value::Null => String::new(),
        Value::String(s) => s.trim().to_string(),
        Value::Number(n) => n.to_string(),
        Value::Bool(b) => b.to_string(),
        Value::Array(arr) => arr
            .iter()
            .map(json_value_to_display)
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join("；"),
        Value::Object(_) => serde_json::to_string(val).unwrap_or_default(),
    }
}

pub fn merge_effective_fields(
    structured_str: Option<&str>,
    edited_str: Option<&str>,
) -> HashMap<String, String> {
    let mut merged: Map<String, Value> = structured_str
        .and_then(|s| serde_json::from_str::<Value>(s).ok())
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();

    if let Some(edited_obj) = edited_str
        .and_then(|s| serde_json::from_str::<Value>(s).ok())
        .and_then(|v| v.as_object().cloned())
    {
        for (k, v) in edited_obj {
            merged.insert(k, v);
        }
    }

    merged
        .into_iter()
        .map(|(k, v)| (k, json_value_to_display(&v)))
        .collect()
}

fn parse_impact_factor(metrics: &HashMap<String, String>) -> Option<f64> {
    let raw = metrics.get("sciif")?.trim();
    if raw.is_empty() {
        return None;
    }
    raw.parse::<f64>().ok()
}

pub fn query_hydrated_project_papers(
    conn: &Connection,
    project_id: &str,
    filter: &ProjectPaperFilter,
) -> AppResult<Vec<HydratedProjectPaper>> {
    let project = projects::get_project_summary(conn, project_id)?;
    let journal_metrics_map = get_project_journal_metrics_map(conn, project_id)?;

    let mut stmt = conn.prepare(
        r#"
        SELECT
            pa.id,
            pp.id,
            pa.title,
            pa.authors_json,
            pa.journal_full,
            pa.journal_abbr,
            pa.publication_year,
            pa.doi,
            pa.pmid,
            pa.keywords_json,
            pa.abstract_text,
            pp.source_type,
            pp.source_file,
            pp.screening_status,
            pp.screening_note,
            pp.reused_from_cache,
            pp.active_analysis_id,
            ar.status,
            ar.raw_response,
            ar.structured_json,
            ar.edited_json,
            ar.title_zh,
            ar.abstract_zh,
            ar.edited_title_zh,
            ar.edited_abstract_zh,
            pp.created_at,
            ar.project_id
        FROM project_papers pp
        INNER JOIN papers pa ON pa.id = pp.paper_id AND pa.deleted_at IS NULL
        LEFT JOIN analysis_results ar ON ar.id = pp.active_analysis_id AND ar.deleted_at IS NULL
        WHERE pp.project_id = ?1 AND pp.deleted_at IS NULL
        "#,
    )?;

    let rows = stmt.query_map(params![project_id], |r| {
        let authors_json: String = r.get(3)?;
        let kw_json: String = r.get(9)?;
        let paper_id: String = r.get(0)?;
        let reused_from_cache = r.get::<_, i64>(15)? != 0;
        let raw_status: Option<String> = r.get(17)?;
        let raw_response: Option<String> = r.get(18)?;
        let structured_str: Option<String> = r.get(19)?;
        let raw_edited_str: Option<String> = r.get(20)?;
        let ai_title_zh: Option<String> = r.get(21)?;
        let ai_abstract_zh: Option<String> = r.get(22)?;
        let raw_edited_title_zh: Option<String> = r.get(23)?;
        let raw_edited_abstract_zh: Option<String> = r.get(24)?;
        let ar_project_id: Option<String> = r.get(26)?;

        // H2: Cross-project reused records NEVER expose source project's private manual edits.
        let is_foreign = reused_from_cache || ar_project_id.as_deref() != Some(project_id);
        let edited_str = if is_foreign { None } else { raw_edited_str };
        let edited_title_zh = if is_foreign { None } else { raw_edited_title_zh };
        let edited_abstract_zh = if is_foreign { None } else { raw_edited_abstract_zh };

        let analysis_status = match raw_status.as_deref() {
            Some("succeeded") if reused_from_cache => "reused_cache".to_string(),
            Some(s) => s.to_string(),
            None => "pending".to_string(),
        };
        let has_edited_json = edited_str.as_deref().is_some_and(|s| {
            let t = s.trim();
            !t.is_empty() && t != "null" && t != "{}"
        });
        let is_edited = has_edited_json
            || edited_title_zh.as_deref().is_some_and(|s| !s.trim().is_empty())
            || edited_abstract_zh.as_deref().is_some_and(|s| !s.trim().is_empty());
        let effective_fields =
            merge_effective_fields(structured_str.as_deref(), edited_str.as_deref());
        let title_zh = edited_title_zh.clone().or_else(|| ai_title_zh.clone());
        let abstract_zh = edited_abstract_zh.clone().or_else(|| ai_abstract_zh.clone());

        let all_metrics = journal_metrics_map
            .get(&paper_id)
            .map(|m| m.metrics.clone())
            .unwrap_or_default();
        let impact_factor = parse_impact_factor(&all_metrics);

        let mut selected_metrics_values = HashMap::new();
        for key in &project.selected_metrics {
            if let Some(val) = all_metrics.get(key) {
                if !val.trim().is_empty() {
                    selected_metrics_values.insert(key.clone(), val.clone());
                }
            }
        }

        Ok(HydratedProjectPaper {
            paper_id,
            project_paper_id: r.get(1)?,
            title: r.get(2)?,
            authors: serde_json::from_str(&authors_json).unwrap_or_default(),
            journal_full: r.get(4)?,
            journal_abbr: r.get(5)?,
            publication_year: r.get(6)?,
            doi: r.get(7)?,
            pmid: r.get(8)?,
            keywords: serde_json::from_str(&kw_json).unwrap_or_default(),
            abstract_text: r.get(10)?,
            source_type: r.get(11)?,
            source_file: r.get(12)?,
            screening_status: r.get(13)?,
            screening_note: r.get(14)?,
            reused_from_cache,
            active_analysis_id: r.get(16)?,
            analysis_status,
            is_edited,
            raw_response,
            effective_fields,
            title_zh,
            abstract_zh,
            ai_title_zh,
            ai_abstract_zh,
            edited_title_zh,
            edited_abstract_zh,
            impact_factor,
            all_metrics,
            selected_metrics_values,
            created_at: r.get(25)?,
        })
    })?;

    let kw_lower = filter
        .keyword
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_lowercase);

    let mut out = Vec::new();
    for row in rows {
        let item = row?;
        if !matches_filter(&item, filter, kw_lower.as_deref()) {
            continue;
        }
        out.push(item);
    }

    let sort_by = filter.sort_by.as_deref().unwrap_or("imported_at");
    let desc = !matches!(filter.sort_dir.as_deref(), Some("asc"));

    out.sort_by(|a, b| {
        let ord = match sort_by {
            "year" => a
                .publication_year
                .unwrap_or(0)
                .cmp(&b.publication_year.unwrap_or(0)),
            "title" => a.title.to_lowercase().cmp(&b.title.to_lowercase()),
            "impact_factor" => {
                let fa = a.impact_factor.unwrap_or(-1.0);
                let fb = b.impact_factor.unwrap_or(-1.0);
                fa.partial_cmp(&fb).unwrap_or(Ordering::Equal)
            }
            "screening_status" => screening_rank(&a.screening_status)
                .cmp(&screening_rank(&b.screening_status)),
            "analysis_status" => analysis_rank(&a.analysis_status)
                .cmp(&analysis_rank(&b.analysis_status)),
            _ => a.created_at.cmp(&b.created_at),
        };
        let directed = if desc { ord.reverse() } else { ord };
        directed.then_with(|| a.paper_id.cmp(&b.paper_id))
    });

    Ok(out)
}

fn screening_rank(status: &str) -> u8 {
    match status {
        "include" => 0,
        "maybe" => 1,
        "unreviewed" => 2,
        "exclude" => 3,
        _ => 4,
    }
}

fn analysis_rank(status: &str) -> u8 {
    match status {
        "succeeded" => 0,
        "reused_cache" => 1,
        "running" => 2,
        "unknown_billed" => 3,
        "failed" => 4,
        _ => 5,
    }
}

fn matches_filter(
    item: &HydratedProjectPaper,
    filter: &ProjectPaperFilter,
    kw_lower: Option<&str>,
) -> bool {
    if !filter.source_types.is_empty()
        && !filter.source_types.iter().any(|s| s == &item.source_type)
    {
        return false;
    }

    if !filter.screening_statuses.is_empty()
        && !filter
            .screening_statuses
            .iter()
            .any(|s| s == &item.screening_status)
    {
        return false;
    }

    if !filter.analysis_statuses.is_empty() {
        let matched = filter.analysis_statuses.iter().any(|wanted| {
            if wanted == "succeeded" {
                item.analysis_status == "succeeded" || item.analysis_status == "reused_cache"
            } else {
                wanted == &item.analysis_status
            }
        });
        if !matched {
            return false;
        }
    }

    if let Some(ymin) = filter.year_min {
        if item.publication_year.is_none_or(|y| y < ymin) {
            return false;
        }
    }
    if let Some(ymax) = filter.year_max {
        if item.publication_year.is_none_or(|y| y > ymax) {
            return false;
        }
    }

    if let Some(min_if) = filter.min_impact_factor {
        if item.impact_factor.is_none_or(|v| v < min_if) {
            return false;
        }
    }

    for mf in &filter.metric_filters {
        let q = mf.query.trim().to_lowercase();
        let k = mf.key.trim();
        if k.is_empty() || q.is_empty() {
            continue;
        }
        let val = item.all_metrics.get(k).map(|s| s.to_lowercase());
        if !val.is_some_and(|v| v.contains(&q)) {
            return false;
        }
    }

    if let Some(kw) = kw_lower {
        let hit = item.title.to_lowercase().contains(kw)
            || item
                .title_zh
                .as_deref()
                .is_some_and(|t| t.to_lowercase().contains(kw))
            || item
                .abstract_zh
                .as_deref()
                .is_some_and(|a| a.to_lowercase().contains(kw))
            || item.authors.iter().any(|a| a.to_lowercase().contains(kw))
            || item
                .journal_full
                .as_deref()
                .is_some_and(|j| j.to_lowercase().contains(kw))
            || item
                .journal_abbr
                .as_deref()
                .is_some_and(|j| j.to_lowercase().contains(kw))
            || item
                .abstract_text
                .as_deref()
                .is_some_and(|a| a.to_lowercase().contains(kw))
            || item
                .doi
                .as_deref()
                .is_some_and(|d| d.to_lowercase().contains(kw))
            || item
                .pmid
                .as_deref()
                .is_some_and(|p| p.to_lowercase().contains(kw))
            || item
                .screening_note
                .as_deref()
                .is_some_and(|n| n.to_lowercase().contains(kw))
            || item
                .effective_fields
                .values()
                .any(|v| v.to_lowercase().contains(kw));
        if !hit {
            return false;
        }
    }

    true
}

pub fn list_review_papers(
    conn: &Connection,
    project_id: &str,
    filter: &ProjectPaperFilter,
) -> AppResult<Vec<ReviewPaperRowDto>> {
    let hydrated = query_hydrated_project_papers(conn, project_id, filter)?;
    Ok(hydrated
        .into_iter()
        .map(|h| ReviewPaperRowDto {
            paper_id: h.paper_id,
            project_paper_id: h.project_paper_id,
            title: h.title,
            authors: h.authors,
            journal_full: h.journal_full,
            journal_abbr: h.journal_abbr,
            publication_year: h.publication_year,
            doi: h.doi,
            pmid: h.pmid,
            has_abstract: h
                .abstract_text
                .as_deref()
                .is_some_and(|s| !s.trim().is_empty()),
            source_type: h.source_type,
            source_file: h.source_file,
            screening_status: h.screening_status,
            screening_note: h.screening_note,
            reused_from_cache: h.reused_from_cache,
            active_analysis_id: h.active_analysis_id,
            analysis_status: h.analysis_status,
            is_edited: h.is_edited,
            impact_factor: h.impact_factor,
            selected_metrics_values: h.selected_metrics_values,
            effective_fields: h.effective_fields,
            title_zh: h.title_zh,
            abstract_zh: h.abstract_zh,
            ai_title_zh: h.ai_title_zh,
            ai_abstract_zh: h.ai_abstract_zh,
            edited_title_zh: h.edited_title_zh,
            edited_abstract_zh: h.edited_abstract_zh,
            created_at: h.created_at,
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{migrations, seeds};
    use crate::dedup::ingest_papers_batch;
    use crate::easyscholar::{parse_easyscholar_response, save_cached_journal_metrics};
    use crate::models::{CreateProjectInput, MetricFilterCriterion, PaperCandidate};
    use serde_json::json;

    fn setup_conn() -> Connection {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        migrations::run_migrations(&mut conn).unwrap();
        seeds::seed_builtin_templates(&mut conn).unwrap();
        conn
    }

    #[test]
    fn cow_manual_edit_isolates_projects_and_resets_cleanly() {
        let mut conn = setup_conn();
        let proj_a = projects::create_project(
            &mut conn,
            CreateProjectInput {
                name: "Project A".into(),
                description: "".into(),
                source_mode: Some("local_import".into()),
                template_id: None,
                download_limit: Some(20),
                selected_metrics: vec![],
                ..Default::default()
            },
        )
        .unwrap();
        let proj_b = projects::create_project(
            &mut conn,
            CreateProjectInput {
                name: "Project B".into(),
                description: "".into(),
                source_mode: Some("local_import".into()),
                template_id: proj_a.template_id.clone(),
                download_limit: Some(20),
                selected_metrics: vec![],
                ..Default::default()
            },
        )
        .unwrap();

        let paper = PaperCandidate {
            pmid: Some("77777".into()),
            doi: Some("10.1000/cow".into()),
            title: "Shared Paper for CoW".into(),
            authors: vec!["Alice".into()],
            journal_full: Some("Nature".into()),
            journal_abbr: None,
            publication_year: Some(2025),
            keywords: vec![],
            abstract_text: Some("Original abstract".into()),
            extra_fields: Default::default(),
            raw_record: None,
            source_type: "wos".into(),
            source_file: None,
        };

        ingest_papers_batch(&mut conn, &proj_a.id, vec![paper.clone()]).unwrap();
        let papers_a = projects::list_project_papers(&conn, &proj_a.id, Default::default()).unwrap();
        let paper_id = papers_a[0].paper_id.clone();

        // Write AI analysis belonging to Project A
        let aid_a = new_id();
        let now = now_ms();
        conn.execute(
            "INSERT INTO analysis_results (id, paper_id, project_id, template_id, template_version, model_id, status, attempts, structured_json, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, 'm1', 'succeeded', 1, '{\"core_conclusion\":\"Original AI\"}', ?6, ?6)",
            params![
                aid_a,
                paper_id,
                proj_a.id,
                proj_a.template_id.as_deref().unwrap(),
                proj_a.template_version.unwrap(),
                now
            ],
        )
        .unwrap();
        conn.execute(
            "UPDATE project_papers SET active_analysis_id = ?2 WHERE project_id = ?1 AND paper_id = ?3",
            params![proj_a.id, aid_a, paper_id],
        )
        .unwrap();

        // Ingest same paper into Project B -> auto-reuses Project A's cache!
        let stats_b = ingest_papers_batch(&mut conn, &proj_b.id, vec![paper]).unwrap();
        assert_eq!(stats_b.reused_cache, 1);

        // User edits analysis in Project B -> CoW must clone a new row for Project B!
        let edited_b = save_paper_analysis_edits(
            &mut conn,
            &proj_b.id,
            &paper_id,
            Some(json!({ "core_conclusion": "Project B Manual Revision" })),
            None,
            None,
        )
        .unwrap();

        assert_ne!(edited_b.id, aid_a, "must allocate new CoW row for Project B");
        assert_eq!(edited_b.project_id.as_deref(), Some(proj_b.id.as_str()));
        assert_eq!(
            edited_b.edited_json.as_ref().unwrap()["core_conclusion"],
            json!("Project B Manual Revision")
        );

        // Verify Project A's snapshot is 100% untouched!
        let detail_a = get_paper_analysis_detail(&conn, &proj_a.id, &paper_id)
            .unwrap()
            .unwrap();
        assert_eq!(detail_a.id, aid_a);
        assert!(detail_a.edited_json.is_none());
        assert_eq!(
            detail_a.structured_json.unwrap()["core_conclusion"],
            json!("Original AI")
        );

        // Reset Project B's edits -> restores AI original cleanly
        let reset_b = reset_paper_analysis_edits(&mut conn, &proj_b.id, &paper_id)
            .unwrap()
            .unwrap();
        assert!(reset_b.edited_json.is_none());
        assert_eq!(
            reset_b.structured_json.unwrap()["core_conclusion"],
            json!("Original AI")
        );
    }

    #[test]
    fn filters_by_screening_year_if_and_university_metric_consistently() {
        let mut conn = setup_conn();
        let proj = projects::create_project(
            &mut conn,
            CreateProjectInput {
                name: "Filter Test".into(),
                description: "".into(),
                source_mode: Some("local_import".into()),
                template_id: None,
                download_limit: Some(20),
                selected_metrics: vec!["sciif".into(), "xdu".into()],
                ..Default::default()
            },
        )
        .unwrap();

        let p1 = PaperCandidate {
            pmid: Some("1".into()),
            doi: Some("10.1000/1".into()),
            title: "High Impact Nature Paper".into(),
            authors: vec!["Alice".into()],
            journal_full: Some("Nature".into()),
            journal_abbr: None,
            publication_year: Some(2025),
            keywords: vec![],
            abstract_text: Some("Immunotherapy breakthrough".into()),
            extra_fields: Default::default(),
            raw_record: None,
            source_type: "wos".into(),
            source_file: None,
        };
        let p2 = PaperCandidate {
            pmid: Some("2".into()),
            doi: Some("10.1000/2".into()),
            title: "Older Lower IF Paper".into(),
            authors: vec!["Bob".into()],
            journal_full: Some("Small Journal".into()),
            journal_abbr: None,
            publication_year: Some(2019),
            keywords: vec![],
            abstract_text: Some("Baseline study".into()),
            extra_fields: Default::default(),
            raw_record: None,
            source_type: "ris".into(),
            source_file: None,
        };
        ingest_papers_batch(&mut conn, &proj.id, vec![p1, p2]).unwrap();

        // Populate EasyScholar cache for Nature (IF=50.5, xdu=A类) and Small Journal (IF=2.1)
        let nat = parse_easyscholar_response(
            "Nature",
            &json!({"code":200,"data":{"officialRank":{"all":{"sciif":"50.5","xdu":"西电A类"}}}}),
        )
        .unwrap();
        let small = parse_easyscholar_response(
            "Small Journal",
            &json!({"code":200,"data":{"officialRank":{"all":{"sciif":"2.1","xdu":"西电C类"}}}}),
        )
        .unwrap();
        save_cached_journal_metrics(&conn, &nat).unwrap();
        save_cached_journal_metrics(&conn, &small).unwrap();

        let all = list_review_papers(&conn, &proj.id, &ProjectPaperFilter::default()).unwrap();
        assert_eq!(all.len(), 2);

        let nat_paper_id = all
            .iter()
            .find(|p| p.title.contains("Nature"))
            .unwrap()
            .paper_id
            .clone();
        let res = update_paper_screening(
            &mut conn,
            &proj.id,
            &[nat_paper_id],
            "include",
            Some("核心必读".into()),
        )
        .unwrap();
        assert_eq!(res.include_count, 1);

        let filtered = list_review_papers(
            &conn,
            &proj.id,
            &ProjectPaperFilter {
                screening_statuses: vec!["include".into()],
                year_min: Some(2024),
                min_impact_factor: Some(10.0),
                metric_filters: vec![MetricFilterCriterion {
                    key: "xdu".into(),
                    query: "A类".into(),
                }],
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(filtered.len(), 1);
        assert_eq!(filtered[0].title, "High Impact Nature Paper");
        assert_eq!(filtered[0].screening_note.as_deref(), Some("核心必读"));
    }

    #[test]
    fn cow_translation_edits_isolate_projects_support_chinese_search_and_reset_cleanly() {
        let mut conn = setup_conn();
        let proj_a = projects::create_project(
            &mut conn,
            CreateProjectInput {
                name: "Trans Project A".into(),
                source_mode: Some("local_import".into()),
                ..Default::default()
            },
        )
        .unwrap();
        let proj_b = projects::create_project(
            &mut conn,
            CreateProjectInput {
                name: "Trans Project B".into(),
                source_mode: Some("local_import".into()),
                template_id: proj_a.template_id.clone(),
                ..Default::default()
            },
        )
        .unwrap();

        let paper = PaperCandidate {
            pmid: Some("88881".into()),
            doi: Some("10.1000/trans-cow".into()),
            title: "Gut Microbiota Modulation in Immunotherapy".into(),
            authors: vec!["Li, Wei".into()],
            journal_full: Some("Nature".into()),
            journal_abbr: None,
            publication_year: Some(2025),
            keywords: vec![],
            abstract_text: Some("Original English abstract.".into()),
            extra_fields: Default::default(),
            raw_record: None,
            source_type: "pubmed".into(),
            source_file: None,
        };

        ingest_papers_batch(&mut conn, &proj_a.id, vec![paper.clone()]).unwrap();
        let paper_id = projects::list_project_papers(&conn, &proj_a.id, Default::default())
            .unwrap()[0]
            .paper_id
            .clone();

        let aid_a = new_id();
        let now = now_ms();
        conn.execute(
            "INSERT INTO analysis_results (id, paper_id, project_id, template_id, template_version, model_id, status, attempts, structured_json, title_zh, abstract_zh, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, 'm1', 'succeeded', 1, '{\"core_conclusion\":\"AI结论\"}', 'AI原始中文标题', 'AI原始中文摘要', ?6, ?6)",
            params![
                aid_a,
                paper_id,
                proj_a.id,
                proj_a.template_id.as_deref().unwrap(),
                proj_a.template_version.unwrap(),
                now
            ],
        )
        .unwrap();
        conn.execute(
            "UPDATE project_papers SET active_analysis_id = ?2 WHERE project_id = ?1 AND paper_id = ?3",
            params![proj_a.id, aid_a, paper_id],
        )
        .unwrap();

        // Project B reuses Project A's analysis (including AI translations)
        let stats_b = ingest_papers_batch(&mut conn, &proj_b.id, vec![paper]).unwrap();
        assert_eq!(stats_b.reused_cache, 1);

        // Edit translation in Project B -> CoW clone must isolate Project A!
        let edited_b = save_paper_analysis_edits(
            &mut conn,
            &proj_b.id,
            &paper_id,
            None,
            Some("项目B人工精修标题".into()),
            Some("项目B人工精修摘要".into()),
        )
        .unwrap();
        assert_ne!(edited_b.id, aid_a);
        assert_eq!(edited_b.title_zh.as_deref(), Some("项目B人工精修标题"));
        assert_eq!(edited_b.abstract_zh.as_deref(), Some("项目B人工精修摘要"));
        assert_eq!(edited_b.ai_title_zh.as_deref(), Some("AI原始中文标题"));
        assert_eq!(edited_b.edited_title_zh.as_deref(), Some("项目B人工精修标题"));

        // Project A snapshot remains completely untouched
        let detail_a = get_paper_analysis_detail(&conn, &proj_a.id, &paper_id)
            .unwrap()
            .unwrap();
        assert_eq!(detail_a.id, aid_a);
        assert_eq!(detail_a.title_zh.as_deref(), Some("AI原始中文标题"));
        assert!(detail_a.edited_title_zh.is_none());

        // Chinese keyword search finds the English paper via translated title/abstract!
        let found_zh = list_review_papers(
            &conn,
            &proj_b.id,
            &ProjectPaperFilter {
                keyword: Some("人工精修标题".into()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(found_zh.len(), 1);
        assert!(found_zh[0].is_edited);
        assert_eq!(found_zh[0].title_zh.as_deref(), Some("项目B人工精修标题"));

        // Reset restores AI original translations cleanly
        let reset_b = reset_paper_analysis_edits(&mut conn, &proj_b.id, &paper_id)
            .unwrap()
            .unwrap();
        assert!(reset_b.edited_title_zh.is_none());
        assert!(reset_b.edited_abstract_zh.is_none());
        assert_eq!(reset_b.title_zh.as_deref(), Some("AI原始中文标题"));
        assert_eq!(reset_b.abstract_zh.as_deref(), Some("AI原始中文摘要"));
    }

    #[test]
    fn h1_manual_edit_on_unanalyzed_paper_uses_manual_only_and_reset_cleans_zombie_row() {
        let mut conn = setup_conn();
        let proj_a = projects::create_project(
            &mut conn,
            CreateProjectInput {
                name: "Manual Only Project A".into(),
                source_mode: Some("local_import".into()),
                ..Default::default()
            },
        )
        .unwrap();
        let proj_b = projects::create_project(
            &mut conn,
            CreateProjectInput {
                name: "Manual Only Project B".into(),
                source_mode: Some("local_import".into()),
                template_id: proj_a.template_id.clone(),
                ..Default::default()
            },
        )
        .unwrap();

        let paper = PaperCandidate {
            pmid: Some("91001".into()),
            doi: Some("10.1000/h1-manual".into()),
            title: "Unanalyzed Paper".into(),
            authors: vec!["Chen, Lin".into()],
            journal_full: Some("Nature".into()),
            journal_abbr: None,
            publication_year: Some(2025),
            keywords: vec![],
            abstract_text: Some("Original abstract.".into()),
            extra_fields: Default::default(),
            raw_record: None,
            source_type: "pubmed".into(),
            source_file: None,
        };

        ingest_papers_batch(&mut conn, &proj_a.id, vec![paper.clone()]).unwrap();
        let paper_id = projects::list_project_papers(&conn, &proj_a.id, Default::default())
            .unwrap()[0]
            .paper_id
            .clone();

        // Save manual translation before AI analysis -> must write status='manual_only'
        let manual = save_paper_analysis_edits(
            &mut conn,
            &proj_a.id,
            &paper_id,
            Some(json!({ "core_conclusion": "我的手填笔记" })),
            Some("我的手填中文标题".into()),
            None,
        )
        .unwrap();
        assert_eq!(manual.status, "manual_only");
        assert_eq!(manual.provider_id.as_deref(), Some("manual"));
        assert_eq!(manual.model_id, "manual");
        assert!(manual.has_manual_edits);

        // Project summary must NOT count manual_only as AI-analyzed
        let sum_a = projects::get_project_summary(&conn, &proj_a.id).unwrap();
        assert_eq!(sum_a.analyzed_count, 0);
        assert_eq!(sum_a.translated_count, 1);

        // Project B importing the exact same paper must NOT reuse Project A's manual_only row!
        let stats_b = ingest_papers_batch(&mut conn, &proj_b.id, vec![paper]).unwrap();
        assert_eq!(stats_b.reused_cache, 0);
        assert!(get_paper_analysis_detail(&conn, &proj_b.id, &paper_id)
            .unwrap()
            .is_none());

        // Resetting edits on a manual_only row must unbind active_analysis_id and remove zombie row!
        let after_reset = reset_paper_analysis_edits(&mut conn, &proj_a.id, &paper_id).unwrap();
        assert!(after_reset.is_none());
        let pp_active: Option<String> = conn
            .query_row(
                "SELECT active_analysis_id FROM project_papers WHERE project_id = ?1 AND paper_id = ?2",
                params![proj_a.id, paper_id],
                |r| r.get(0),
            )
            .unwrap();
        assert!(pp_active.is_none());
    }

    #[test]
    fn h2_cross_project_cache_never_leaks_source_edits_and_reset_is_isolated() {
        let mut conn = setup_conn();
        let proj_a = projects::create_project(
            &mut conn,
            CreateProjectInput {
                name: "H2 Source A".into(),
                source_mode: Some("local_import".into()),
                ..Default::default()
            },
        )
        .unwrap();
        let proj_b = projects::create_project(
            &mut conn,
            CreateProjectInput {
                name: "H2 Target B".into(),
                source_mode: Some("local_import".into()),
                template_id: proj_a.template_id.clone(),
                ..Default::default()
            },
        )
        .unwrap();

        let paper = PaperCandidate {
            pmid: Some("92001".into()),
            doi: Some("10.1000/h2-isolation".into()),
            title: "Cross-Project Isolation Paper".into(),
            authors: vec!["Wang, Bo".into()],
            journal_full: Some("Science".into()),
            journal_abbr: None,
            publication_year: Some(2025),
            keywords: vec![],
            abstract_text: Some("Original abstract.".into()),
            extra_fields: Default::default(),
            raw_record: None,
            source_type: "wos".into(),
            source_file: None,
        };

        ingest_papers_batch(&mut conn, &proj_a.id, vec![paper.clone()]).unwrap();
        let paper_id = projects::list_project_papers(&conn, &proj_a.id, Default::default())
            .unwrap()[0]
            .paper_id
            .clone();

        // Project A has succeeded AI output + private manual edits in Project A
        let aid_a = new_id();
        let now = now_ms();
        conn.execute(
            "INSERT INTO analysis_results (id, paper_id, project_id, template_id, template_version, provider_id, model_id, status, attempts, structured_json, title_zh, abstract_zh, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, 'prov-1', 'm1', 'succeeded', 1, '{\"core_conclusion\":\"AI原始结论\"}', 'AI原始标题', 'AI原始摘要', ?6, ?6)",
            params![
                aid_a,
                paper_id,
                proj_a.id,
                proj_a.template_id.as_deref().unwrap(),
                proj_a.template_version.unwrap(),
                now
            ],
        )
        .unwrap();
        conn.execute(
            "UPDATE project_papers SET active_analysis_id = ?2 WHERE project_id = ?1 AND paper_id = ?3",
            params![proj_a.id, aid_a, paper_id],
        )
        .unwrap();
        save_paper_analysis_edits(
            &mut conn,
            &proj_a.id,
            &paper_id,
            Some(json!({ "core_conclusion": "项目A机密人工修订" })),
            Some("项目A机密标题译文".into()),
            Some("项目A机密摘要译文".into()),
        )
        .unwrap();

        // Project B imports the same paper -> reuses Project A's AI cache
        let stats_b = ingest_papers_batch(&mut conn, &proj_b.id, vec![paper]).unwrap();
        assert_eq!(stats_b.reused_cache, 1);

        // 1. Project B detail MUST only expose AI originals, with has_manual_edits == false!
        let detail_b = get_paper_analysis_detail(&conn, &proj_b.id, &paper_id)
            .unwrap()
            .unwrap();
        assert!(!detail_b.has_manual_edits);
        assert!(detail_b.edited_json.is_none());
        assert!(detail_b.edited_title_zh.is_none());
        assert!(detail_b.edited_abstract_zh.is_none());
        assert_eq!(detail_b.title_zh.as_deref(), Some("AI原始标题"));
        assert_eq!(detail_b.abstract_zh.as_deref(), Some("AI原始摘要"));

        // 2. Project B review table MUST only expose AI originals, with is_edited == false!
        let rows_b = list_review_papers(&conn, &proj_b.id, &ProjectPaperFilter::default()).unwrap();
        assert_eq!(rows_b.len(), 1);
        assert!(!rows_b[0].is_edited);
        assert_eq!(
            rows_b[0].effective_fields.get("core_conclusion").map(String::as_str),
            Some("AI原始结论")
        );
        assert_eq!(rows_b[0].title_zh.as_deref(), Some("AI原始标题"));

        // 3. Resetting in Project B while still reusing Project A's row MUST NOT mutate Project A!
        let reset_b = reset_paper_analysis_edits(&mut conn, &proj_b.id, &paper_id)
            .unwrap()
            .unwrap();
        assert!(!reset_b.has_manual_edits);
        assert_eq!(reset_b.title_zh.as_deref(), Some("AI原始标题"));

        let detail_a_still_intact = get_paper_analysis_detail(&conn, &proj_a.id, &paper_id)
            .unwrap()
            .unwrap();
        assert!(detail_a_still_intact.has_manual_edits);
        assert_eq!(
            detail_a_still_intact.edited_title_zh.as_deref(),
            Some("项目A机密标题译文")
        );

        // Seed non-zero source cost on Project A to verify P1-7 CoW clone never duplicates cost to Project B
        conn.execute(
            "UPDATE analysis_results SET prompt_tokens = 800, completion_tokens = 200, estimated_cost_usd = 0.05, cost_currency = 'USD' WHERE id = ?1",
            params![aid_a],
        )
        .unwrap();

        // 4. Partial CoW save in Project B (only editing title_zh) MUST NOT inherit Project A's edited_json or cost!
        let partial_b = save_paper_analysis_edits(
            &mut conn,
            &proj_b.id,
            &paper_id,
            None,
            Some("项目B专属标题".into()),
            None,
        )
        .unwrap();
        assert_ne!(partial_b.id, aid_a);
        assert!(partial_b.edited_json.is_none());
        assert!(partial_b.edited_abstract_zh.is_none());
        assert_eq!(partial_b.edited_title_zh.as_deref(), Some("项目B专属标题"));
        assert_eq!(partial_b.prompt_tokens, 0);
        assert_eq!(partial_b.completion_tokens, 0);
        assert_eq!(partial_b.estimated_cost_usd, 0.0);
        assert!(partial_b.cost_currency.is_none());

        let cost_a = crate::db::repo::compute_project_cost_by_currency(&conn, &proj_a.id).unwrap();
        let cost_b = crate::db::repo::compute_project_cost_by_currency(&conn, &proj_b.id).unwrap();
        assert!((cost_a.get("USD").copied().unwrap_or(0.0) - 0.05).abs() < 1e-6);
        assert!(cost_b.is_empty(), "P1-7: target project CoW clone must record zero cost, got {:?}", cost_b);
    }
}
