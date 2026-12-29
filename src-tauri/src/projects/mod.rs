use std::collections::{BTreeMap, HashMap};

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;

use crate::db::{new_id, now_ms, repo};
use crate::error::{AppError, AppResult};
use crate::models::{
    AnalysisSummaryDto, CreateProjectInput, DataQualityAudit, ProjectDetailDto,
    ProjectPaperDetailDto, ProjectPaperItemDto, ProjectPapersQuery, ProjectSummaryDto,
    UpdateProjectInput,
};

/// H4: Startup self-healing resets any projects stuck in `status = 'downloading'`
/// after an unexpected crash or restart back to `status = 'idle'` (NEVER `'paused'`),
/// so PubMed download interruptions are never misidentified as paused AI batch runs.
pub fn recover_stale_downloading_projects(conn: &Connection) -> AppResult<usize> {
    let now = now_ms();
    let updated = conn.execute(
        r#"
        UPDATE projects
        SET status = 'idle',
            pause_reason = NULL,
            updated_at = ?1
        WHERE status = 'downloading' AND deleted_at IS NULL
        "#,
        params![now],
    )?;
    if updated > 0 {
        log::warn!(
            "Recovered {} project(s) left in 'downloading' state after restart -> idle",
            updated
        );
    }
    Ok(updated)
}

fn resolve_template(
    conn: &Connection,
    requested_id: Option<&str>,
) -> AppResult<(Option<String>, Option<i64>)> {
    if let Some(tid) = requested_id.map(str::trim).filter(|s| !s.is_empty()) {
        let found: Option<(String, i64)> = conn
            .query_row(
                "SELECT id, version FROM templates WHERE id = ?1 AND deleted_at IS NULL",
                params![tid],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        match found {
            Some((id, ver)) => Ok((Some(id), Some(ver))),
            None => Err(AppError::NotFound(format!("未找到模板 {tid}"))),
        }
    } else {
        // Default to first built-in template
        let default_tpl: Option<(String, i64)> = conn
            .query_row(
                "SELECT id, version FROM templates WHERE deleted_at IS NULL ORDER BY is_builtin DESC, created_at ASC LIMIT 1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        Ok(match default_tpl {
            Some((id, ver)) => (Some(id), Some(ver)),
            None => (None, None),
        })
    }
}

fn validate_source_mode(mode: &str) -> AppResult<String> {
    match mode.trim() {
        "pubmed_online" | "local_import" | "mixed" => Ok(mode.trim().to_string()),
        other => Err(AppError::Validation(format!(
            "不支持的项目来源模式：{other}"
        ))),
    }
}

pub fn list_projects(conn: &Connection) -> AppResult<Vec<ProjectSummaryDto>> {
    let mut stmt = conn.prepare(
        r#"
        SELECT
            p.id,
            p.name,
            p.description,
            p.source_mode,
            p.query_question,
            p.ai_generated_query,
            p.executed_query,
            p.pubmed_hit_count,
            p.download_limit,
            p.template_id,
            p.template_version,
            t.name AS template_name,
            p.selected_metrics_json,
            p.include_translation,
            p.status,
            p.pause_reason,
            p.created_at,
            p.updated_at,
            COALESCE(agg.paper_count, 0),
            COALESCE(agg.analyzed_count, 0),
            COALESCE(agg.translated_count, 0),
            COALESCE(agg.reused_cache_count, 0),
            COALESCE(agg.include_count, 0),
            COALESCE(agg.exclude_count, 0),
            COALESCE(agg.maybe_count, 0),
            COALESCE(agg.unreviewed_count, 0)
        FROM projects p
        LEFT JOIN templates t ON t.id = p.template_id
        LEFT JOIN (
            SELECT
                pp.project_id,
                COUNT(*) AS paper_count,
                SUM(
                    CASE
                        WHEN ar.status = 'succeeded'
                         AND COALESCE(ar.provider_id, '') != 'manual'
                         AND COALESCE(ar.model_id, '') != 'manual'
                        THEN 1 ELSE 0
                    END
                ) AS analyzed_count,
                SUM(
                    CASE
                        WHEN (ar.title_zh IS NOT NULL AND TRIM(ar.title_zh) != '')
                          OR (ar.abstract_zh IS NOT NULL AND TRIM(ar.abstract_zh) != '')
                          OR (
                              pp.reused_from_cache = 0
                              AND ar.project_id = pp.project_id
                              AND (
                                  (ar.edited_title_zh IS NOT NULL AND TRIM(ar.edited_title_zh) != '')
                                  OR (ar.edited_abstract_zh IS NOT NULL AND TRIM(ar.edited_abstract_zh) != '')
                              )
                          )
                        THEN 1 ELSE 0
                    END
                ) AS translated_count,
                SUM(CASE WHEN pp.reused_from_cache = 1 THEN 1 ELSE 0 END) AS reused_cache_count,
                SUM(CASE WHEN pp.screening_status = 'include' THEN 1 ELSE 0 END) AS include_count,
                SUM(CASE WHEN pp.screening_status = 'exclude' THEN 1 ELSE 0 END) AS exclude_count,
                SUM(CASE WHEN pp.screening_status = 'maybe' THEN 1 ELSE 0 END) AS maybe_count,
                SUM(CASE WHEN pp.screening_status = 'unreviewed' THEN 1 ELSE 0 END) AS unreviewed_count
            FROM project_papers pp
            INNER JOIN papers pa ON pa.id = pp.paper_id AND pa.deleted_at IS NULL
            LEFT JOIN analysis_results ar ON ar.id = pp.active_analysis_id AND ar.deleted_at IS NULL
            WHERE pp.deleted_at IS NULL
            GROUP BY pp.project_id
        ) agg ON agg.project_id = p.id
        WHERE p.deleted_at IS NULL
        ORDER BY p.updated_at DESC, p.created_at DESC
        "#,
    )?;

    let rows = stmt.query_map([], map_project_summary_row)?;
    let mut out = Vec::new();
    for row in rows {
        let mut item = row?;
        item.cost_by_currency = repo::compute_project_cost_by_currency(conn, &item.id)?;
        out.push(item);
    }
    Ok(out)
}

pub fn get_project_summary(conn: &Connection, project_id: &str) -> AppResult<ProjectSummaryDto> {
    let mut summary = conn.query_row(
        r#"
        SELECT
            p.id,
            p.name,
            p.description,
            p.source_mode,
            p.query_question,
            p.ai_generated_query,
            p.executed_query,
            p.pubmed_hit_count,
            p.download_limit,
            p.template_id,
            p.template_version,
            t.name AS template_name,
            p.selected_metrics_json,
            p.include_translation,
            p.status,
            p.pause_reason,
            p.created_at,
            p.updated_at,
            COALESCE(agg.paper_count, 0),
            COALESCE(agg.analyzed_count, 0),
            COALESCE(agg.translated_count, 0),
            COALESCE(agg.reused_cache_count, 0),
            COALESCE(agg.include_count, 0),
            COALESCE(agg.exclude_count, 0),
            COALESCE(agg.maybe_count, 0),
            COALESCE(agg.unreviewed_count, 0)
        FROM projects p
        LEFT JOIN templates t ON t.id = p.template_id
        LEFT JOIN (
            SELECT
                pp.project_id,
                COUNT(*) AS paper_count,
                SUM(
                    CASE
                        WHEN ar.status = 'succeeded'
                         AND COALESCE(ar.provider_id, '') != 'manual'
                         AND COALESCE(ar.model_id, '') != 'manual'
                        THEN 1 ELSE 0
                    END
                ) AS analyzed_count,
                SUM(
                    CASE
                        WHEN (ar.title_zh IS NOT NULL AND TRIM(ar.title_zh) != '')
                          OR (ar.abstract_zh IS NOT NULL AND TRIM(ar.abstract_zh) != '')
                          OR (
                              pp.reused_from_cache = 0
                              AND ar.project_id = pp.project_id
                              AND (
                                  (ar.edited_title_zh IS NOT NULL AND TRIM(ar.edited_title_zh) != '')
                                  OR (ar.edited_abstract_zh IS NOT NULL AND TRIM(ar.edited_abstract_zh) != '')
                              )
                          )
                        THEN 1 ELSE 0
                    END
                ) AS translated_count,
                SUM(CASE WHEN pp.reused_from_cache = 1 THEN 1 ELSE 0 END) AS reused_cache_count,
                SUM(CASE WHEN pp.screening_status = 'include' THEN 1 ELSE 0 END) AS include_count,
                SUM(CASE WHEN pp.screening_status = 'exclude' THEN 1 ELSE 0 END) AS exclude_count,
                SUM(CASE WHEN pp.screening_status = 'maybe' THEN 1 ELSE 0 END) AS maybe_count,
                SUM(CASE WHEN pp.screening_status = 'unreviewed' THEN 1 ELSE 0 END) AS unreviewed_count
            FROM project_papers pp
            INNER JOIN papers pa ON pa.id = pp.paper_id AND pa.deleted_at IS NULL
            LEFT JOIN analysis_results ar ON ar.id = pp.active_analysis_id AND ar.deleted_at IS NULL
            WHERE pp.deleted_at IS NULL
            GROUP BY pp.project_id
        ) agg ON agg.project_id = p.id
        WHERE p.id = ?1 AND p.deleted_at IS NULL
        "#,
        params![project_id],
        map_project_summary_row,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound(format!("未找到项目 {project_id}")))?;
    summary.cost_by_currency = repo::compute_project_cost_by_currency(conn, project_id)?;
    Ok(summary)
}

fn map_project_summary_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<ProjectSummaryDto> {
    let metrics_json: String = row.get(12)?;
    let selected_metrics: Vec<String> = serde_json::from_str(&metrics_json).unwrap_or_default();

    Ok(ProjectSummaryDto {
        id: row.get(0)?,
        name: row.get(1)?,
        description: row.get(2)?,
        source_mode: row.get(3)?,
        query_question: row.get(4)?,
        ai_generated_query: row.get(5)?,
        executed_query: row.get(6)?,
        pubmed_hit_count: row.get(7)?,
        download_limit: row.get(8)?,
        template_id: row.get(9)?,
        template_version: row.get(10)?,
        template_name: row.get(11)?,
        selected_metrics,
        include_translation: row.get::<_, i64>(13)? != 0,
        status: row.get(14)?,
        pause_reason: row.get(15)?,
        created_at: row.get(16)?,
        updated_at: row.get(17)?,
        paper_count: row.get(18)?,
        analyzed_count: row.get(19)?,
        translated_count: row.get(20)?,
        reused_cache_count: row.get(21)?,
        include_count: row.get(22)?,
        exclude_count: row.get(23)?,
        maybe_count: row.get(24)?,
        unreviewed_count: row.get(25)?,
        cost_by_currency: BTreeMap::new(),
    })
}

pub fn create_project(
    conn: &mut Connection,
    input: CreateProjectInput,
) -> AppResult<ProjectSummaryDto> {
    let name = input.name.trim().to_string();
    if name.is_empty() {
        return Err(AppError::Validation("项目名称不能为空".into()));
    }
    let source_mode = validate_source_mode(input.source_mode.as_deref().unwrap_or("pubmed_online"))?;
    let (template_id, template_version) = resolve_template(conn, input.template_id.as_deref())?;
    let download_limit = input.download_limit.unwrap_or(20).clamp(1, 5000);
    let effective_metrics = if input.selected_metrics.is_empty() {
        crate::easyscholar::recommended_metric_keys()
    } else {
        input.selected_metrics
    };
    let metrics_json = serde_json::to_string(&effective_metrics)?;
    let include_translation = input.include_translation.unwrap_or_else(|| {
        crate::db::repo::load_app_settings(conn, false, false)
            .map(|s| s.include_translation_in_analysis)
            .unwrap_or(true)
    });
    let id = new_id();
    let now = now_ms();

    conn.execute(
        r#"
        INSERT INTO projects (
            id, name, description, source_mode, download_limit,
            template_id, template_version, selected_metrics_json, include_translation,
            status, created_at, updated_at, deleted_at
        )
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'idle', ?10, ?10, NULL)
        "#,
        params![
            id,
            name,
            input.description.trim(),
            source_mode,
            download_limit,
            template_id,
            template_version,
            metrics_json,
            i64::from(include_translation),
            now,
        ],
    )?;

    get_project_summary(conn, &id)
}

pub fn update_project(
    conn: &mut Connection,
    project_id: &str,
    input: UpdateProjectInput,
) -> AppResult<ProjectSummaryDto> {
    let existing = get_project_summary(conn, project_id)?;
    let now = now_ms();

    let name = match input.name {
        Some(n) => {
            let trimmed = n.trim().to_string();
            if trimmed.is_empty() {
                return Err(AppError::Validation("项目名称不能为空".into()));
            }
            trimmed
        }
        None => existing.name,
    };
    let description = input
        .description
        .map(|d| d.trim().to_string())
        .unwrap_or(existing.description);
    let source_mode = match input.source_mode {
        Some(m) => validate_source_mode(&m)?,
        None => existing.source_mode,
    };
    let download_limit = input
        .download_limit
        .map(|v| v.clamp(1, 5000))
        .unwrap_or(existing.download_limit);
    let selected_metrics_json = serde_json::to_string(
        &input
            .selected_metrics
            .unwrap_or(existing.selected_metrics),
    )?;
    let include_translation = input
        .include_translation
        .unwrap_or(existing.include_translation);

    let mut template_changed = false;
    let (template_id, template_version) = match input.template_id {
        Some(ref tid) => {
            let resolved = resolve_template(conn, Some(tid))?;
            if resolved.0 != existing.template_id || resolved.1 != existing.template_version {
                template_changed = true;
            }
            resolved
        }
        None => (existing.template_id, existing.template_version),
    };

    let tx = conn.transaction()?;
    tx.execute(
        r#"
        UPDATE projects
        SET name = ?2,
            description = ?3,
            source_mode = ?4,
            download_limit = ?5,
            template_id = ?6,
            template_version = ?7,
            selected_metrics_json = ?8,
            include_translation = ?9,
            updated_at = ?10
        WHERE id = ?1 AND deleted_at IS NULL
        "#,
        params![
            project_id,
            name,
            description,
            source_mode,
            download_limit,
            template_id,
            template_version,
            selected_metrics_json,
            i64::from(include_translation),
            now,
        ],
    )?;

    // When template switches, recompute cached analysis binding for every paper in this project
    if template_changed {
        rebind_project_template_cache(&tx, project_id, template_id.as_deref(), template_version, now)?;
    }

    tx.commit()?;
    get_project_summary(conn, project_id)
}

fn rebind_project_template_cache(
    conn: &Connection,
    project_id: &str,
    template_id: Option<&str>,
    template_version: Option<i64>,
    now: i64,
) -> AppResult<()> {
    let mut stmt = conn.prepare(
        "SELECT id, paper_id FROM project_papers WHERE project_id = ?1 AND deleted_at IS NULL",
    )?;
    let links: Vec<(String, String)> = stmt
        .query_map(params![project_id], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<Result<Vec<_>, _>>()?;
    drop(stmt);

    for (pp_id, paper_id) in links {
        let cached_id: Option<String> = match (template_id, template_version) {
            (Some(tid), Some(tver)) => {
                repo::find_reusable_ai_analysis(conn, &paper_id, tid, tver)?.map(|(id, _)| id)
            }
            _ => None,
        };
        let reused = i64::from(cached_id.is_some());
        conn.execute(
            r#"
            UPDATE project_papers
            SET active_analysis_id = ?2,
                reused_from_cache = ?3,
                updated_at = ?4
            WHERE id = ?1
            "#,
            params![pp_id, cached_id, reused, now],
        )?;
    }

    Ok(())
}

pub fn clone_project_config(
    conn: &mut Connection,
    source_project_id: &str,
    new_name: Option<String>,
) -> AppResult<ProjectSummaryDto> {
    let src = get_project_summary(conn, source_project_id)?;
    let target_name = new_name
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| format!("{}（副本）", src.name));
    let id = new_id();
    let now = now_ms();
    let metrics_json = serde_json::to_string(&src.selected_metrics)?;

    conn.execute(
        r#"
        INSERT INTO projects (
            id, name, description, source_mode,
            query_question, ai_generated_query, executed_query,
            download_limit, template_id, template_version, selected_metrics_json,
            include_translation, status, created_at, updated_at, deleted_at
        )
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 'idle', ?13, ?13, NULL)
        "#,
        params![
            id,
            target_name,
            src.description,
            src.source_mode,
            src.query_question,
            src.ai_generated_query,
            src.executed_query,
            src.download_limit,
            src.template_id,
            src.template_version,
            metrics_json,
            i64::from(src.include_translation),
            now,
        ],
    )?;

    get_project_summary(conn, &id)
}

/// Soft-deletes a project and its `project_papers` links while preserving
/// global `papers` and `analysis_results` cache intact.
pub fn delete_project(conn: &mut Connection, project_id: &str) -> AppResult<()> {
    let now = now_ms();
    let tx = conn.transaction()?;
    let affected = tx.execute(
        "UPDATE projects SET deleted_at = ?2, updated_at = ?2 WHERE id = ?1 AND deleted_at IS NULL",
        params![project_id, now],
    )?;
    if affected == 0 {
        return Err(AppError::NotFound(format!("未找到项目 {project_id}")));
    }
    tx.execute(
        "UPDATE project_papers SET deleted_at = ?2, updated_at = ?2 WHERE project_id = ?1 AND deleted_at IS NULL",
        params![project_id, now],
    )?;
    tx.commit()?;
    Ok(())
}

pub fn compute_data_quality_audit(
    conn: &Connection,
    project_id: &str,
) -> AppResult<DataQualityAudit> {
    let mut stmt = conn.prepare(
        r#"
        SELECT
            pa.title,
            pa.authors_json,
            pa.journal_full,
            pa.journal_abbr,
            pa.doi,
            pa.abstract_text,
            pp.source_type,
            pp.reused_from_cache
        FROM project_papers pp
        INNER JOIN papers pa ON pa.id = pp.paper_id AND pa.deleted_at IS NULL
        WHERE pp.project_id = ?1 AND pp.deleted_at IS NULL
        "#,
    )?;

    let mut total_papers = 0i64;
    let mut reused_cache_count = 0i64;
    let mut source_breakdown: HashMap<String, i64> = HashMap::new();
    let mut title_covered = 0i64;
    let mut authors_covered = 0i64;
    let mut journal_covered = 0i64;
    let mut doi_covered = 0i64;
    let mut abstract_covered = 0i64;

    let rows = stmt.query_map(params![project_id], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, Option<String>>(2)?,
            row.get::<_, Option<String>>(3)?,
            row.get::<_, Option<String>>(4)?,
            row.get::<_, Option<String>>(5)?,
            row.get::<_, String>(6)?,
            row.get::<_, i64>(7)?,
        ))
    })?;

    for row in rows {
        let (title, authors_json, j_full, j_abbr, doi, abs_text, src_type, reused) = row?;
        total_papers += 1;
        if reused != 0 {
            reused_cache_count += 1;
        }
        *source_breakdown.entry(src_type).or_insert(0) += 1;

        if !title.trim().is_empty() && title.trim() != "Untitled Record" {
            title_covered += 1;
        }
        let authors: Vec<String> = serde_json::from_str(&authors_json).unwrap_or_default();
        if !authors.is_empty() {
            authors_covered += 1;
        }
        if j_full.as_deref().is_some_and(|s| !s.trim().is_empty())
            || j_abbr.as_deref().is_some_and(|s| !s.trim().is_empty())
        {
            journal_covered += 1;
        }
        if doi.as_deref().is_some_and(|s| !s.trim().is_empty()) {
            doi_covered += 1;
        }
        if abs_text.as_deref().is_some_and(|s| !s.trim().is_empty()) {
            abstract_covered += 1;
        }
    }

    let rate = |covered: i64| -> f64 {
        if total_papers == 0 {
            0.0
        } else {
            (covered as f64 / total_papers as f64) * 100.0
        }
    };

    let title_rate = rate(title_covered);
    let authors_rate = rate(authors_covered);
    let journal_rate = rate(journal_covered);
    let doi_rate = rate(doi_covered);
    let abstract_rate = rate(abstract_covered);
    let overall_completeness = if total_papers == 0 {
        0.0
    } else {
        (title_rate + authors_rate + journal_rate + doi_rate + abstract_rate) / 5.0
    };

    Ok(DataQualityAudit {
        total_papers,
        reused_cache_count,
        source_breakdown,
        title_covered,
        authors_covered,
        journal_covered,
        doi_covered,
        abstract_covered,
        title_missing: total_papers - title_covered,
        authors_missing: total_papers - authors_covered,
        journal_missing: total_papers - journal_covered,
        doi_missing: total_papers - doi_covered,
        abstract_missing: total_papers - abstract_covered,
        title_rate,
        authors_rate,
        journal_rate,
        doi_rate,
        abstract_rate,
        overall_completeness,
    })
}

pub fn get_project_detail(conn: &Connection, project_id: &str) -> AppResult<ProjectDetailDto> {
    let project = get_project_summary(conn, project_id)?;
    let quality = compute_data_quality_audit(conn, project_id)?;
    // M6: Allow reading soft-deleted historical frozen template snapshots (marked `is_deleted: true`).
    let bound_template = project
        .template_id
        .as_deref()
        .and_then(|tid| crate::templates::get_template_including_deleted(conn, tid).ok());
    let cost_by_currency = project.cost_by_currency.clone();
    Ok(ProjectDetailDto {
        project,
        quality,
        bound_template,
        cost_by_currency,
    })
}

pub fn list_project_papers(
    conn: &Connection,
    project_id: &str,
    query: ProjectPapersQuery,
) -> AppResult<Vec<ProjectPaperItemDto>> {
    // Ensure project exists
    let _ = get_project_summary(conn, project_id)?;

    let search = query
        .search
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| format!("%{}%", s.to_ascii_lowercase()));

    let source_type = query
        .source_type
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "all")
        .map(str::to_string);

    let order_clause = match query.sort_by.as_deref().unwrap_or("imported_desc") {
        "year_desc" => "COALESCE(pa.publication_year, 0) DESC, pp.created_at DESC",
        "year_asc" => "COALESCE(pa.publication_year, 9999) ASC, pp.created_at DESC",
        "title_asc" => "LOWER(pa.title) ASC, pp.created_at DESC",
        _ => "pp.created_at DESC, pa.id DESC",
    };

    let sql = format!(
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
            CASE WHEN pa.abstract_text IS NOT NULL AND TRIM(pa.abstract_text) != '' THEN 1 ELSE 0 END,
            pp.source_type,
            pp.source_file,
            pp.screening_status,
            pp.screening_note,
            pp.reused_from_cache,
            pp.active_analysis_id,
            ar.status,
            pp.created_at
        FROM project_papers pp
        INNER JOIN papers pa ON pa.id = pp.paper_id AND pa.deleted_at IS NULL
        LEFT JOIN analysis_results ar ON ar.id = pp.active_analysis_id AND ar.deleted_at IS NULL
        WHERE pp.project_id = ?1
          AND pp.deleted_at IS NULL
          AND (?2 IS NULL OR pp.source_type = ?2)
          AND (
              ?3 IS NULL
              OR LOWER(pa.title) LIKE ?3
              OR LOWER(pa.authors_json) LIKE ?3
              OR LOWER(COALESCE(pa.journal_full, '')) LIKE ?3
              OR LOWER(COALESCE(pa.journal_abbr, '')) LIKE ?3
              OR LOWER(COALESCE(pa.abstract_text, '')) LIKE ?3
              OR LOWER(COALESCE(pa.doi, '')) LIKE ?3
              OR LOWER(COALESCE(pa.pmid, '')) LIKE ?3
          )
        ORDER BY {order_clause}
        "#
    );

    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params![project_id, source_type, search], |row| {
        let authors_json: String = row.get(3)?;
        let authors: Vec<String> = serde_json::from_str(&authors_json).unwrap_or_default();
        Ok(ProjectPaperItemDto {
            paper_id: row.get(0)?,
            project_paper_id: row.get(1)?,
            title: row.get(2)?,
            authors,
            journal_full: row.get(4)?,
            journal_abbr: row.get(5)?,
            publication_year: row.get(6)?,
            doi: row.get(7)?,
            pmid: row.get(8)?,
            has_abstract: row.get::<_, i64>(9)? != 0,
            source_type: row.get(10)?,
            source_file: row.get(11)?,
            screening_status: row.get(12)?,
            screening_note: row.get(13)?,
            reused_from_cache: row.get::<_, i64>(14)? != 0,
            active_analysis_id: row.get(15)?,
            analysis_status: row.get(16)?,
            created_at: row.get(17)?,
        })
    })?;

    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn get_project_paper_detail(
    conn: &Connection,
    project_id: &str,
    paper_id: &str,
) -> AppResult<ProjectPaperDetailDto> {
    let row = conn
        .query_row(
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
                pa.extra_fields_json,
                pp.source_type,
                pp.source_file,
                pp.screening_status,
                pp.screening_note,
                pp.reused_from_cache,
                pp.active_analysis_id,
                pp.created_at,
                pa.updated_at
            FROM project_papers pp
            INNER JOIN papers pa ON pa.id = pp.paper_id AND pa.deleted_at IS NULL
            WHERE pp.project_id = ?1 AND pp.paper_id = ?2 AND pp.deleted_at IS NULL
            "#,
            params![project_id, paper_id],
            |r| {
                let authors_json: String = r.get(3)?;
                let keywords_json: String = r.get(9)?;
                let extra_json: String = r.get(11)?;
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    serde_json::from_str::<Vec<String>>(&authors_json).unwrap_or_default(),
                    r.get::<_, Option<String>>(4)?,
                    r.get::<_, Option<String>>(5)?,
                    r.get::<_, Option<i64>>(6)?,
                    r.get::<_, Option<String>>(7)?,
                    r.get::<_, Option<String>>(8)?,
                    serde_json::from_str::<Vec<String>>(&keywords_json).unwrap_or_default(),
                    r.get::<_, Option<String>>(10)?,
                    serde_json::from_str::<Value>(&extra_json).unwrap_or(Value::Object(Default::default())),
                    r.get::<_, String>(12)?,
                    r.get::<_, Option<String>>(13)?,
                    r.get::<_, String>(14)?,
                    r.get::<_, Option<String>>(15)?,
                    r.get::<_, i64>(16)? != 0,
                    r.get::<_, Option<String>>(17)?,
                    r.get::<_, i64>(18)?,
                    r.get::<_, i64>(19)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound("在该项目中未找到指定文献".into()))?;

    let analysis_summary = match &row.17 {
        Some(aid) => conn
            .query_row(
                r#"
                SELECT id, template_id, template_version, model_id, status, updated_at
                FROM analysis_results
                WHERE id = ?1 AND deleted_at IS NULL
                "#,
                params![aid],
                |r| {
                    Ok(AnalysisSummaryDto {
                        id: r.get(0)?,
                        template_id: r.get(1)?,
                        template_version: r.get(2)?,
                        model_id: r.get(3)?,
                        status: r.get(4)?,
                        updated_at: r.get(5)?,
                    })
                },
            )
            .optional()?,
        None => None,
    };

    Ok(ProjectPaperDetailDto {
        paper_id: row.0,
        project_paper_id: row.1,
        title: row.2,
        authors: row.3,
        journal_full: row.4,
        journal_abbr: row.5,
        publication_year: row.6,
        doi: row.7,
        pmid: row.8,
        keywords: row.9,
        abstract_text: row.10,
        extra_fields: row.11,
        source_type: row.12,
        source_file: row.13,
        screening_status: row.14,
        screening_note: row.15,
        reused_from_cache: row.16,
        analysis_summary,
        created_at: row.18,
        updated_at: row.19,
    })
}

pub fn remove_project_papers(
    conn: &mut Connection,
    project_id: &str,
    paper_ids: &[String],
) -> AppResult<usize> {
    if paper_ids.is_empty() {
        return Ok(0);
    }
    let now = now_ms();
    let tx = conn.transaction()?;
    let mut removed = 0usize;
    for pid in paper_ids {
        removed += tx.execute(
            "UPDATE project_papers SET deleted_at = ?3, updated_at = ?3 WHERE project_id = ?1 AND paper_id = ?2 AND deleted_at IS NULL",
            params![project_id, pid, now],
        )?;
    }
    tx.execute(
        "UPDATE projects SET updated_at = ?2 WHERE id = ?1",
        params![project_id, now],
    )?;
    tx.commit()?;
    Ok(removed)
}

pub fn mark_project_source_mode_after_ingest(
    conn: &Connection,
    project_id: &str,
    incoming_kind: &str,
) -> AppResult<()> {
    let now = now_ms();
    let current: Option<String> = conn
        .query_row(
            "SELECT source_mode FROM projects WHERE id = ?1 AND deleted_at IS NULL",
            params![project_id],
            |r| r.get(0),
        )
        .optional()?;

    let next_mode = match (current.as_deref(), incoming_kind) {
        (Some("pubmed_online"), "local_import") | (Some("local_import"), "pubmed_online") => {
            // Only become mixed if project actually has papers from both sides
            let has_online: i64 = conn.query_row(
                "SELECT COUNT(*) FROM project_papers WHERE project_id = ?1 AND deleted_at IS NULL AND source_type = 'pubmed_online'",
                params![project_id],
                |r| r.get(0),
            )?;
            let has_local: i64 = conn.query_row(
                "SELECT COUNT(*) FROM project_papers WHERE project_id = ?1 AND deleted_at IS NULL AND source_type != 'pubmed_online'",
                params![project_id],
                |r| r.get(0),
            )?;
            if has_online > 0 && has_local > 0 {
                "mixed"
            } else {
                incoming_kind
            }
        }
        (Some("mixed"), _) => "mixed",
        _ => incoming_kind,
    };

    conn.execute(
        "UPDATE projects SET source_mode = ?2, updated_at = ?3 WHERE id = ?1",
        params![project_id, next_mode, now],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{migrations, repo, seeds};
    use crate::dedup::ingest_papers_batch;
    use crate::models::PaperCandidate;
    use serde_json::Map;

    fn setup_conn() -> Connection {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        migrations::run_migrations(&mut conn).unwrap();
        seeds::seed_builtin_templates(&mut conn).unwrap();
        conn
    }

    #[test]
    fn project_crud_soft_delete_isolation_and_quality_audit() {
        let mut conn = setup_conn();
        let templates = repo::list_templates(&conn).unwrap();
        let tpl1 = &templates[0];
        let tpl2 = &templates[1];

        let p = create_project(
            &mut conn,
            CreateProjectInput {
                name: "肠道菌群研究".into(),
                description: "初筛队列".into(),
                source_mode: Some("local_import".into()),
                template_id: Some(tpl1.id.clone()),
                download_limit: Some(25),
                selected_metrics: vec!["sciif".into()],
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(p.download_limit, 25);
        assert_eq!(p.template_id.as_deref(), Some(tpl1.id.as_str()));

        // Ingest 2 papers: one complete, one missing abstract & DOI
        let c1 = PaperCandidate {
            pmid: Some("10001".into()),
            doi: Some("10.1000/one".into()),
            title: "Complete Paper".into(),
            authors: vec!["Alice".into()],
            journal_full: Some("Nature".into()),
            journal_abbr: None,
            publication_year: Some(2024),
            keywords: vec!["AI".into()],
            abstract_text: Some("Full abstract text.".into()),
            extra_fields: Map::new(),
            raw_record: None,
            source_type: "wos".into(),
            source_file: Some("a.xlsx".into()),
        };
        let c2 = PaperCandidate {
            pmid: None,
            doi: None,
            title: "Partial Paper".into(),
            authors: vec![],
            journal_full: None,
            journal_abbr: Some("Lancet".into()),
            publication_year: Some(2023),
            keywords: vec![],
            abstract_text: None,
            extra_fields: Map::new(),
            raw_record: None,
            source_type: "ris".into(),
            source_file: Some("b.ris".into()),
        };
        ingest_papers_batch(&mut conn, &p.id, vec![c1, c2]).unwrap();

        let detail = get_project_detail(&conn, &p.id).unwrap();
        assert_eq!(detail.quality.total_papers, 2);
        assert_eq!(detail.quality.title_covered, 2);
        assert_eq!(detail.quality.authors_covered, 1);
        assert_eq!(detail.quality.journal_covered, 2);
        assert_eq!(detail.quality.doi_covered, 1);
        assert_eq!(detail.quality.abstract_covered, 1);
        assert!((detail.quality.overall_completeness - 70.0).abs() < 0.01);

        // Create cached analysis for tpl2 on paper 1, then switch project template -> must auto-bind!
        let papers = list_project_papers(&conn, &p.id, ProjectPapersQuery::default()).unwrap();
        let complete_paper = papers.iter().find(|x| x.title == "Complete Paper").unwrap();
        let aid = new_id();
        let now = now_ms();
        conn.execute(
            "INSERT INTO analysis_results (id, paper_id, project_id, template_id, template_version, model_id, status, attempts, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, 'm1', 'succeeded', 1, ?6, ?6)",
            params![aid, complete_paper.paper_id, p.id, tpl2.id, tpl2.version, now],
        )
        .unwrap();

        let updated = update_project(
            &mut conn,
            &p.id,
            UpdateProjectInput {
                template_id: Some(tpl2.id.clone()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(updated.reused_cache_count, 1);

        // Clone config should not copy papers
        let cloned = clone_project_config(&mut conn, &p.id, Some("配置副本".into())).unwrap();
        assert_eq!(cloned.paper_count, 0);
        assert_eq!(cloned.template_id, updated.template_id);

        // Soft-deleting original project keeps global papers & analysis_results intact!
        delete_project(&mut conn, &p.id).unwrap();
        let global_papers: i64 = conn
            .query_row("SELECT COUNT(*) FROM papers WHERE deleted_at IS NULL", [], |r| r.get(0))
            .unwrap();
        assert_eq!(global_papers, 2);
    }

    #[test]
    fn recovers_stale_downloading_projects_on_startup() {
        let mut conn = setup_conn();
        let p = create_project(
            &mut conn,
            CreateProjectInput {
                name: "中断的下载".into(),
                description: "".into(),
                source_mode: Some("pubmed_online".into()),
                template_id: None,
                download_limit: Some(20),
                selected_metrics: vec![],
                ..Default::default()
            },
        )
        .unwrap();

        conn.execute(
            "UPDATE projects SET status = 'downloading' WHERE id = ?1",
            params![p.id],
        )
        .unwrap();

        let recovered = recover_stale_downloading_projects(&conn).unwrap();
        assert_eq!(recovered, 1);

        // H4: Interrupted downloads recover to `idle` with NULL pause_reason (NEVER `paused`)
        let after = get_project_summary(&conn, &p.id).unwrap();
        assert_eq!(after.status, "idle");
        assert!(after.pause_reason.is_none());
    }

    #[test]
    fn m6_deleting_custom_template_preserves_readonly_snapshot_for_bound_project() {
        let mut conn = setup_conn();
        let custom = crate::templates::save_template(
            &mut conn,
            crate::models::SaveTemplateInput {
                id: None,
                slug: Some("deletable-custom-tpl".into()),
                name: "待删除自定义模板".into(),
                description: "测试软删快照".into(),
                output_language: "zh-CN".into(),
                fields: vec![crate::models::TemplateField {
                    key: "key_finding".into(),
                    label: "关键发现".into(),
                    description: "".into(),
                    data_type: "text".into(),
                    required: true,
                }],
                custom_instructions: None,
            },
        )
        .unwrap();
        let proj = create_project(
            &mut conn,
            CreateProjectInput {
                name: "绑定待删模板项目".into(),
                source_mode: Some("local_import".into()),
                template_id: Some(custom.id.clone()),
                ..Default::default()
            },
        )
        .unwrap();

        // Soft-delete the custom template
        crate::templates::delete_template(&mut conn, &custom.id).unwrap();

        // Project summary & detail MUST still expose template name and frozen read-only snapshot with `is_deleted: true`!
        let detail = get_project_detail(&conn, &proj.id).unwrap();
        assert_eq!(
            detail.project.template_name.as_deref(),
            Some("待删除自定义模板")
        );
        let bound = detail
            .bound_template
            .expect("deleted bound template must remain readable as snapshot");
        assert!(bound.is_deleted);
        assert_eq!(bound.fields[0].label, "关键发现");
    }

    #[test]
    fn project_detail_returns_frozen_v1_bound_template_after_v2_upgrade() {
        let mut conn = setup_conn();
        let v1 = crate::templates::save_template(
            &mut conn,
            crate::models::SaveTemplateInput {
                id: None,
                slug: Some("custom-freeze-check".into()),
                name: "自定义冻结模板".into(),
                description: "".into(),
                output_language: "zh-CN".into(),
                fields: vec![crate::models::TemplateField {
                    key: "f1".into(),
                    label: "字段1".into(),
                    description: "".into(),
                    data_type: "text".into(),
                    required: true,
                }],
                custom_instructions: None,
            },
        )
        .unwrap();
        let proj_v1 = create_project(
            &mut conn,
            CreateProjectInput {
                name: "绑定v1的项目".into(),
                description: "".into(),
                source_mode: Some("local_import".into()),
                template_id: Some(v1.id.clone()),
                download_limit: Some(20),
                selected_metrics: vec![],
                ..Default::default()
            },
        )
        .unwrap();
        let v2 = crate::templates::save_template(
            &mut conn,
            crate::models::SaveTemplateInput {
                id: Some(v1.id.clone()),
                slug: Some(v1.slug.clone()),
                name: "自定义冻结模板 v2".into(),
                description: "".into(),
                output_language: "zh-CN".into(),
                fields: vec![
                    crate::models::TemplateField {
                        key: "f1".into(),
                        label: "字段1".into(),
                        description: "".into(),
                        data_type: "text".into(),
                        required: true,
                    },
                    crate::models::TemplateField {
                        key: "f2".into(),
                        label: "字段2".into(),
                        description: "".into(),
                        data_type: "text".into(),
                        required: false,
                    },
                ],
                custom_instructions: None,
            },
        )
        .unwrap();
        assert_eq!(v2.version, 2);
        let detail = get_project_detail(&conn, &proj_v1.id).unwrap();
        let bound = detail
            .bound_template
            .expect("bound_template must be returned for frozen v1");
        assert_eq!(bound.id, v1.id);
        assert_eq!(bound.version, 1);
        assert_eq!(bound.fields.len(), 1);
    }
}
