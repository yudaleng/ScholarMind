use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{Read, Write};
use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

use crate::error::{AppError, AppResult};
use crate::models::{
    BackupArchivePreview, BackupEntityCounts, BackupExportResult, BackupImportResult,
};
use crate::projects;

const BACKUP_FORMAT_VERSION: u32 = 1;
const MAX_MANIFEST_BYTES: u64 = 2 * 1024 * 1024; // 2 MiB
const MAX_ENTRY_BYTES: u64 = 256 * 1024 * 1024; // 256 MiB
const MAX_TOTAL_ARCHIVE_BYTES: u64 = 512 * 1024 * 1024; // 512 MiB

const ALLOWED_BACKUP_FILES: &[&str] = &[
    "papers.jsonl",
    "templates.jsonl",
    "projects.jsonl",
    "project_papers.jsonl",
    "analysis_results.jsonl",
    "journal_metrics_cache.jsonl",
    "providers_public.jsonl",
    "app_settings_public.jsonl",
];

const PUBLIC_SETTING_KEYS: &[&str] = &[
    "query_generation_slot",
    "batch_analysis_slot",
    "pubmed_email",
    "pubmed_tool",
    "default_concurrency",
    "default_timeout_secs",
    "default_download_limit",
    "disable_thinking_for_reasoning_models",
    "include_translation_in_analysis",
    "enable_screening_mode",
    "theme",
    "language",
    "onboarding_completed",
    "auto_check_updates",
    "update_feed_url",
];

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BackupManifest {
    format_version: u32,
    app_version: String,
    exported_at: String,
    bundle_type: String,
    contains_secrets: bool,
    project_name: Option<String>,
    counts: BackupEntityCounts,
    checksums: HashMap<String, String>,
}

#[derive(Debug, Serialize, Deserialize)]
struct PaperRow {
    id: String,
    canonical_pmid: Option<String>,
    canonical_doi: Option<String>,
    title_norm: String,
    title: String,
    authors_json: String,
    journal_full: Option<String>,
    journal_abbr: Option<String>,
    publication_year: Option<i64>,
    doi: Option<String>,
    pmid: Option<String>,
    keywords_json: String,
    abstract_text: Option<String>,
    extra_fields_json: String,
    raw_records_json: String,
    created_at: i64,
    updated_at: i64,
}

#[derive(Debug, Serialize, Deserialize)]
struct TemplateRow {
    id: String,
    slug: String,
    name: String,
    version: i64,
    is_builtin: i64,
    description: String,
    output_language: String,
    fields_json: String,
    custom_instructions: Option<String>,
    created_at: i64,
    updated_at: i64,
}

fn default_one() -> i64 {
    1
}

#[derive(Debug, Serialize, Deserialize)]
struct ProjectRow {
    id: String,
    name: String,
    description: String,
    source_mode: String,
    query_question: Option<String>,
    ai_generated_query: Option<String>,
    executed_query: Option<String>,
    pubmed_hit_count: Option<i64>,
    download_limit: i64,
    template_id: Option<String>,
    template_version: Option<i64>,
    selected_metrics_json: String,
    #[serde(default = "default_one")]
    include_translation: i64,
    status: String,
    pause_reason: Option<String>,
    total_prompt_tokens: i64,
    total_completion_tokens: i64,
    estimated_cost_usd: f64,
    created_at: i64,
    updated_at: i64,
}

#[derive(Debug, Serialize, Deserialize)]
struct ProjectPaperRow {
    id: String,
    project_id: String,
    paper_id: String,
    source_type: String,
    source_file: Option<String>,
    screening_status: String,
    screening_note: Option<String>,
    active_analysis_id: Option<String>,
    reused_from_cache: i64,
    created_at: i64,
    updated_at: i64,
}

#[derive(Debug, Serialize, Deserialize)]
struct AnalysisRow {
    id: String,
    paper_id: String,
    project_id: Option<String>,
    template_id: String,
    template_version: i64,
    provider_id: Option<String>,
    model_id: String,
    status: String,
    attempts: i64,
    raw_response: Option<String>,
    structured_json: Option<String>,
    edited_json: Option<String>,
    #[serde(default)]
    title_zh: Option<String>,
    #[serde(default)]
    abstract_zh: Option<String>,
    #[serde(default)]
    edited_title_zh: Option<String>,
    #[serde(default)]
    edited_abstract_zh: Option<String>,
    prompt_tokens: i64,
    completion_tokens: i64,
    estimated_cost_usd: f64,
    #[serde(default)]
    cost_currency: Option<String>,
    error_code: Option<String>,
    error_message: Option<String>,
    next_retry_at: Option<i64>,
    created_at: i64,
    updated_at: i64,
}

#[derive(Debug, Serialize, Deserialize)]
struct JournalMetricsRow {
    journal_norm: String,
    journal_raw: String,
    issn: Option<String>,
    official_rank_json: Option<String>,
    custom_rank_json: Option<String>,
    metrics_json: String,
    fetched_at: i64,
    expires_at: i64,
    updated_at: i64,
}

/// Strictly public provider metadata — zero API keys!
#[derive(Debug, Serialize, Deserialize)]
struct PublicProviderRow {
    id: String,
    preset: String,
    name: String,
    base_url: String,
    supports_models_api: i64,
    enabled_models_json: String,
    manual_models_json: String,
    model_pricing_json: String,
    is_enabled: i64,
    sort_order: i64,
    created_at: i64,
    updated_at: i64,
}

#[derive(Debug, Serialize, Deserialize)]
struct PublicSettingRow {
    key: String,
    value_json: String,
    updated_at: i64,
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(digest.len() * 2);
    for b in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{b:02x}");
    }
    hex
}

fn serialize_jsonl<T: Serialize>(items: &[T]) -> AppResult<Vec<u8>> {
    let mut out = Vec::new();
    for item in items {
        let line = serde_json::to_string(item)?;
        out.extend_from_slice(line.as_bytes());
        out.push(b'\n');
    }
    Ok(out)
}

fn parse_jsonl<T: for<'de> Deserialize<'de>>(bytes: &[u8]) -> AppResult<Vec<T>> {
    let text = std::str::from_utf8(bytes)
        .map_err(|_| AppError::Validation("备份包中包含非 UTF-8 数据文件".into()))?;
    let mut out = Vec::new();
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        out.push(serde_json::from_str::<T>(trimmed)?);
    }
    Ok(out)
}

pub fn export_full_backup(
    conn: &Connection,
    output_path: &Path,
) -> AppResult<BackupExportResult> {
    export_archive(conn, None, output_path)
}

pub fn export_project_bundle(
    conn: &Connection,
    project_id: &str,
    output_path: &Path,
) -> AppResult<BackupExportResult> {
    export_archive(conn, Some(project_id), output_path)
}

fn export_archive(
    conn: &Connection,
    single_project_id: Option<&str>,
    output_path: &Path,
) -> AppResult<BackupExportResult> {
    if let Some(parent) = output_path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)?;
        }
    }

    let bundle_type = if single_project_id.is_some() {
        "single_project".to_string()
    } else {
        "full_library".to_string()
    };

    let project_name = match single_project_id {
        Some(pid) => Some(projects::get_project_summary(conn, pid)?.name),
        None => None,
    };

    let projects_rows = query_projects(conn, single_project_id)?;
    let project_papers_rows = query_project_papers(conn, single_project_id)?;
    let paper_ids: HashSet<String> = project_papers_rows
        .iter()
        .map(|pp| pp.paper_id.clone())
        .collect();
    let active_analysis_ids: HashSet<String> = project_papers_rows
        .iter()
        .filter_map(|pp| pp.active_analysis_id.clone())
        .collect();

    let papers_rows = query_papers(conn, single_project_id.map(|_| &paper_ids))?;
    let analysis_rows = query_analyses(conn, single_project_id, &active_analysis_ids)?;

    let mut template_ids = HashSet::new();
    for p in &projects_rows {
        if let Some(tid) = &p.template_id {
            template_ids.insert(tid.clone());
        }
    }
    for a in &analysis_rows {
        template_ids.insert(a.template_id.clone());
    }
    let templates_rows = query_templates(conn, single_project_id.map(|_| &template_ids))?;

    let mut journal_norms: HashSet<String> = HashSet::new();
    for p in &papers_rows {
        for cand in crate::easyscholar::build_journal_lookup_candidates(
            p.journal_full.as_deref(),
            p.journal_abbr.as_deref(),
        ) {
            journal_norms.insert(crate::easyscholar::normalize_journal_name(&cand));
        }
    }
    let metrics_rows = query_journal_metrics(conn, single_project_id.map(|_| &journal_norms))?;

    let (providers_rows, settings_rows) = if single_project_id.is_none() {
        (query_public_providers(conn)?, query_public_settings(conn)?)
    } else {
        (vec![], vec![])
    };

    let counts = BackupEntityCounts {
        papers: papers_rows.len(),
        projects: projects_rows.len(),
        project_papers: project_papers_rows.len(),
        templates: templates_rows.len(),
        analysis_results: analysis_rows.len(),
        journal_metrics_cache: metrics_rows.len(),
        providers: providers_rows.len(),
        app_settings: settings_rows.len(),
    };

    let mut files_payload: Vec<(&str, Vec<u8>)> = vec![
        ("templates.jsonl", serialize_jsonl(&templates_rows)?),
        ("papers.jsonl", serialize_jsonl(&papers_rows)?),
        ("projects.jsonl", serialize_jsonl(&projects_rows)?),
        ("project_papers.jsonl", serialize_jsonl(&project_papers_rows)?),
        ("analysis_results.jsonl", serialize_jsonl(&analysis_rows)?),
        ("journal_metrics_cache.jsonl", serialize_jsonl(&metrics_rows)?),
    ];

    if single_project_id.is_none() {
        files_payload.push(("providers_public.jsonl", serialize_jsonl(&providers_rows)?));
        files_payload.push((
            "app_settings_public.jsonl",
            serialize_jsonl(&settings_rows)?,
        ));
    }

    let mut checksums = HashMap::new();
    for (name, bytes) in &files_payload {
        checksums.insert((*name).to_string(), sha256_hex(bytes));
    }

    let manifest = BackupManifest {
        format_version: BACKUP_FORMAT_VERSION,
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        exported_at: chrono::Utc::now().to_rfc3339(),
        bundle_type: bundle_type.clone(),
        contains_secrets: false,
        project_name,
        counts: counts.clone(),
        checksums,
    };

    let manifest_bytes = serde_json::to_vec_pretty(&manifest)?;

    let file = File::create(output_path)?;
    let mut zip = ZipWriter::new(file);
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

    zip.start_file("manifest.json", options)
        .map_err(|e| AppError::Io(format!("写入 manifest.json 失败：{e}")))?;
    zip.write_all(&manifest_bytes)?;

    for (name, bytes) in files_payload {
        zip.start_file(name, options)
            .map_err(|e| AppError::Io(format!("写入 {name} 失败：{e}")))?;
        zip.write_all(&bytes)?;
    }

    zip.finish()
        .map_err(|e| AppError::Io(format!("完成 ZIP 归档失败：{e}")))?;

    Ok(BackupExportResult {
        output_path: output_path.to_string_lossy().to_string(),
        bundle_type,
        contains_secrets: false,
        counts,
    })
}

fn read_bounded_zip_entry<R: Read>(
    entry: &mut R,
    file_name: &str,
    max_bytes: u64,
) -> AppResult<Vec<u8>> {
    let mut buf = Vec::new();
    let mut limited = entry.take(max_bytes + 1);
    limited.read_to_end(&mut buf)?;
    if buf.len() as u64 > max_bytes {
        return Err(AppError::Validation(format!(
            "备份文件「{file_name}」解压体积超过安全上限（{} MiB），已拒绝加载",
            max_bytes / (1024 * 1024)
        )));
    }
    Ok(buf)
}

fn read_and_verify_archive(
    archive_path: &Path,
) -> AppResult<(BackupManifest, HashMap<String, Vec<u8>>)> {
    if !archive_path.exists() {
        return Err(AppError::NotFound(format!(
            "备份文件不存在：{}",
            archive_path.display()
        )));
    }
    let file = File::open(archive_path)?;
    let mut archive = ZipArchive::new(file)
        .map_err(|e| AppError::Validation(format!("无效的 .scholarmind.zip 压缩包：{e}")))?;

    let manifest: BackupManifest = {
        let mut mf = archive
            .by_name("manifest.json")
            .map_err(|_| AppError::Validation("备份包缺少 manifest.json".into()))?;
        let buf = read_bounded_zip_entry(&mut mf, "manifest.json", MAX_MANIFEST_BYTES)?;
        serde_json::from_slice(&buf)
            .map_err(|e| AppError::Validation(format!("manifest.json 格式无效：{e}")))?
    };

    if manifest.format_version != BACKUP_FORMAT_VERSION {
        return Err(AppError::Validation(format!(
            "不支持的备份格式版本：{}",
            manifest.format_version
        )));
    }

    let mut total_bytes: u64 = 0;
    let mut contents = HashMap::new();
    for (file_name, expected_sha) in &manifest.checksums {
        // P1-5: Reject path traversal or unknown files outside the strict backup allowlist
        if file_name.contains('/')
            || file_name.contains('\\')
            || file_name.contains("..")
            || !ALLOWED_BACKUP_FILES.contains(&file_name.as_str())
        {
            return Err(AppError::Validation(format!(
                "备份包包含非法或不受支持的文件条目：{file_name}"
            )));
        }

        let mut entry = archive.by_name(file_name).map_err(|_| {
            AppError::Validation(format!("备份包缺少声明的数据文件：{file_name}"))
        })?;
        let remaining = MAX_TOTAL_ARCHIVE_BYTES.saturating_sub(total_bytes);
        let cap = MAX_ENTRY_BYTES.min(remaining);
        let buf = read_bounded_zip_entry(&mut entry, file_name, cap)?;
        total_bytes = total_bytes.saturating_add(buf.len() as u64);

        let actual_sha = sha256_hex(&buf);
        if &actual_sha != expected_sha {
            return Err(AppError::Validation(format!(
                "备份文件「{file_name}」SHA-256 校验失败，文件可能已损坏或被篡改"
            )));
        }
        contents.insert(file_name.clone(), buf);
    }

    Ok((manifest, contents))
}

pub fn inspect_backup_archive(archive_path: &Path) -> AppResult<BackupArchivePreview> {
    let (manifest, _) = read_and_verify_archive(archive_path)?;
    Ok(BackupArchivePreview {
        archive_path: archive_path.to_string_lossy().to_string(),
        format_version: manifest.format_version,
        app_version: manifest.app_version,
        exported_at: manifest.exported_at,
        bundle_type: manifest.bundle_type,
        contains_secrets: manifest.contains_secrets,
        project_name: manifest.project_name,
        checksum_verified: true,
        counts: manifest.counts,
    })
}

/// Imports a verified `.scholarmind.zip` archive idempotently inside a SINGLE SQLite transaction.
/// Handles both full restore into an empty DB and merging a shared single-project bundle into
/// an existing library without conflicts or clobbering newer records.
pub fn import_backup_archive(
    conn: &mut Connection,
    archive_path: &Path,
) -> AppResult<BackupImportResult> {
    let (manifest, contents) = read_and_verify_archive(archive_path)?;

    let templates_rows: Vec<TemplateRow> = contents
        .get("templates.jsonl")
        .map(|b| parse_jsonl(b))
        .transpose()?
        .unwrap_or_default();
    let papers_rows: Vec<PaperRow> = contents
        .get("papers.jsonl")
        .map(|b| parse_jsonl(b))
        .transpose()?
        .unwrap_or_default();
    let projects_rows: Vec<ProjectRow> = contents
        .get("projects.jsonl")
        .map(|b| parse_jsonl(b))
        .transpose()?
        .unwrap_or_default();
    let analysis_rows: Vec<AnalysisRow> = contents
        .get("analysis_results.jsonl")
        .map(|b| parse_jsonl(b))
        .transpose()?
        .unwrap_or_default();
    let project_papers_rows: Vec<ProjectPaperRow> = contents
        .get("project_papers.jsonl")
        .map(|b| parse_jsonl(b))
        .transpose()?
        .unwrap_or_default();
    let metrics_rows: Vec<JournalMetricsRow> = contents
        .get("journal_metrics_cache.jsonl")
        .map(|b| parse_jsonl(b))
        .transpose()?
        .unwrap_or_default();
    let providers_rows: Vec<PublicProviderRow> = contents
        .get("providers_public.jsonl")
        .map(|b| parse_jsonl(b))
        .transpose()?
        .unwrap_or_default();
    let settings_rows: Vec<PublicSettingRow> = contents
        .get("app_settings_public.jsonl")
        .map(|b| parse_jsonl(b))
        .transpose()?
        .unwrap_or_default();

    let tx = conn.transaction()?;

    // 1. Templates (map incoming id -> target id by id or (slug, version); always resurrect soft-deleted rows)
    let mut tpl_id_map: HashMap<String, String> = HashMap::new();
    let mut imported_templates = 0usize;
    for t in templates_rows {
        let existing_by_slug: Option<(String, i64, Option<i64>)> = tx
            .query_row(
                "SELECT id, updated_at, deleted_at FROM templates WHERE slug = ?1 AND version = ?2",
                params![t.slug, t.version],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;

        if let Some((existing_id, existing_upd, existing_deleted_at)) = existing_by_slug {
            tpl_id_map.insert(t.id.clone(), existing_id.clone());
            // P1-5: Unconditionally resurrect soft-deleted template rows even if deleted_at > backup.updated_at
            if existing_deleted_at.is_some() || (t.is_builtin == 0 && t.updated_at > existing_upd) {
                tx.execute(
                    r#"
                    UPDATE templates
                    SET name = ?2, description = ?3, output_language = ?4,
                        fields_json = ?5, custom_instructions = ?6,
                        updated_at = MAX(updated_at, ?7), deleted_at = NULL
                    WHERE id = ?1
                    "#,
                    params![
                        existing_id,
                        t.name,
                        t.description,
                        t.output_language,
                        t.fields_json,
                        t.custom_instructions,
                        t.updated_at,
                    ],
                )?;
                if existing_deleted_at.is_some() {
                    imported_templates += 1;
                }
            }
        } else {
            tx.execute(
                r#"
                INSERT INTO templates (
                    id, slug, name, version, is_builtin, description,
                    output_language, fields_json, custom_instructions,
                    created_at, updated_at, deleted_at
                )
                VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, NULL)
                ON CONFLICT(id) DO UPDATE SET
                    name = excluded.name,
                    description = excluded.description,
                    output_language = excluded.output_language,
                    fields_json = excluded.fields_json,
                    custom_instructions = excluded.custom_instructions,
                    updated_at = MAX(templates.updated_at, excluded.updated_at),
                    deleted_at = NULL
                "#,
                params![
                    t.id,
                    t.slug,
                    t.name,
                    t.version,
                    t.is_builtin,
                    t.description,
                    t.output_language,
                    t.fields_json,
                    t.custom_instructions,
                    t.created_at,
                    t.updated_at,
                ],
            )?;
            tpl_id_map.insert(t.id.clone(), t.id);
            imported_templates += 1;
        }
    }

    // 2. Papers (match by id -> canonical_pmid -> canonical_doi -> title_norm)
    let mut paper_id_map: HashMap<String, String> = HashMap::new();
    let mut imported_papers = 0usize;
    let mut merged_papers = 0usize;

    for p in papers_rows {
        // P1-5: Query by PK without `deleted_at IS NULL` so soft-deleted papers are resurrected instead of hitting PK UNIQUE conflict
        let mut target_existing: Option<(String, i64, Option<i64>)> = tx
            .query_row(
                "SELECT id, updated_at, deleted_at FROM papers WHERE id = ?1",
                params![p.id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;

        if target_existing.is_none() {
            if let Some(ref pmid) = p.canonical_pmid {
                target_existing = tx
                    .query_row(
                        "SELECT id, updated_at, deleted_at FROM papers WHERE canonical_pmid = ?1 AND deleted_at IS NULL",
                        params![pmid],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                    )
                    .optional()?;
            }
        }
        if target_existing.is_none() {
            if let Some(ref doi) = p.canonical_doi {
                target_existing = tx
                    .query_row(
                        "SELECT id, updated_at, deleted_at FROM papers WHERE canonical_doi = ?1 AND deleted_at IS NULL",
                        params![doi],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                    )
                    .optional()?;
            }
        }
        if target_existing.is_none() && !p.title_norm.is_empty() {
            target_existing = tx
                .query_row(
                    "SELECT id, updated_at, deleted_at FROM papers WHERE title_norm = ?1 AND deleted_at IS NULL LIMIT 1",
                    params![p.title_norm],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()?;
        }

        if let Some((existing_id, existing_upd, existing_deleted_at)) = target_existing {
            paper_id_map.insert(p.id.clone(), existing_id.clone());
            if existing_deleted_at.is_some() {
                imported_papers += 1;
            } else {
                merged_papers += 1;
            }
            if existing_deleted_at.is_some() || p.updated_at > existing_upd {
                tx.execute(
                    r#"
                    UPDATE papers
                    SET title = CASE WHEN LENGTH(?2) > LENGTH(title) THEN ?2 ELSE title END,
                        authors_json = CASE WHEN authors_json = '[]' THEN ?3 ELSE authors_json END,
                        journal_full = COALESCE(journal_full, ?4),
                        journal_abbr = COALESCE(journal_abbr, ?5),
                        publication_year = COALESCE(publication_year, ?6),
                        keywords_json = CASE WHEN keywords_json = '[]' THEN ?7 ELSE keywords_json END,
                        abstract_text = CASE WHEN abstract_text IS NULL OR LENGTH(?8) > LENGTH(abstract_text) THEN ?8 ELSE abstract_text END,
                        updated_at = MAX(updated_at, ?9),
                        deleted_at = NULL
                    WHERE id = ?1
                    "#,
                    params![
                        existing_id,
                        p.title,
                        p.authors_json,
                        p.journal_full,
                        p.journal_abbr,
                        p.publication_year,
                        p.keywords_json,
                        p.abstract_text,
                        p.updated_at,
                    ],
                )?;
            }
        } else {
            tx.execute(
                r#"
                INSERT INTO papers (
                    id, canonical_pmid, canonical_doi, title_norm, title,
                    authors_json, journal_full, journal_abbr, publication_year,
                    doi, pmid, keywords_json, abstract_text,
                    extra_fields_json, raw_records_json,
                    created_at, updated_at, deleted_at
                )
                VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, NULL)
                ON CONFLICT(id) DO UPDATE SET
                    title = CASE WHEN LENGTH(excluded.title) > LENGTH(papers.title) THEN excluded.title ELSE papers.title END,
                    updated_at = MAX(papers.updated_at, excluded.updated_at),
                    deleted_at = NULL
                "#,
                params![
                    p.id,
                    p.canonical_pmid,
                    p.canonical_doi,
                    p.title_norm,
                    p.title,
                    p.authors_json,
                    p.journal_full,
                    p.journal_abbr,
                    p.publication_year,
                    p.doi,
                    p.pmid,
                    p.keywords_json,
                    p.abstract_text,
                    p.extra_fields_json,
                    p.raw_records_json,
                    p.created_at,
                    p.updated_at,
                ],
            )?;
            paper_id_map.insert(p.id.clone(), p.id);
            imported_papers += 1;
        }
    }

    // 3. Journal metrics cache
    let mut imported_journal_metrics = 0usize;
    for m in metrics_rows {
        tx.execute(
            r#"
            INSERT INTO journal_metrics_cache (
                journal_norm, journal_raw, issn,
                official_rank_json, custom_rank_json, metrics_json,
                fetched_at, expires_at, updated_at
            )
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
            ON CONFLICT(journal_norm) DO UPDATE SET
                journal_raw = CASE WHEN excluded.fetched_at >= journal_metrics_cache.fetched_at THEN excluded.journal_raw ELSE journal_metrics_cache.journal_raw END,
                issn = COALESCE(excluded.issn, journal_metrics_cache.issn),
                official_rank_json = CASE WHEN excluded.fetched_at >= journal_metrics_cache.fetched_at THEN excluded.official_rank_json ELSE journal_metrics_cache.official_rank_json END,
                custom_rank_json = CASE WHEN excluded.fetched_at >= journal_metrics_cache.fetched_at THEN excluded.custom_rank_json ELSE journal_metrics_cache.custom_rank_json END,
                metrics_json = CASE WHEN excluded.fetched_at >= journal_metrics_cache.fetched_at THEN excluded.metrics_json ELSE journal_metrics_cache.metrics_json END,
                fetched_at = MAX(journal_metrics_cache.fetched_at, excluded.fetched_at),
                expires_at = MAX(journal_metrics_cache.expires_at, excluded.expires_at),
                updated_at = MAX(journal_metrics_cache.updated_at, excluded.updated_at)
            "#,
            params![
                m.journal_norm,
                m.journal_raw,
                m.issn,
                m.official_rank_json,
                m.custom_rank_json,
                m.metrics_json,
                m.fetched_at,
                m.expires_at,
                m.updated_at,
            ],
        )?;
        imported_journal_metrics += 1;
    }

    // 4. Projects
    let mut imported_projects = 0usize;
    let mut valid_project_ids = HashSet::new();
    for proj in projects_rows {
        let mapped_tpl = proj
            .template_id
            .as_ref()
            .and_then(|id| tpl_id_map.get(id).cloned().or_else(|| Some(id.clone())));
        let safe_status = match proj.status.as_str() {
            "downloading" => "idle".to_string(),
            "running" => "paused".to_string(),
            _ => proj.status,
        };
        let safe_pause_reason = if safe_status == "idle" {
            None
        } else {
            proj.pause_reason
        };
        tx.execute(
            r#"
            INSERT INTO projects (
                id, name, description, source_mode,
                query_question, ai_generated_query, executed_query,
                pubmed_hit_count, download_limit, template_id, template_version,
                selected_metrics_json, include_translation, status, pause_reason,
                total_prompt_tokens, total_completion_tokens, estimated_cost_usd,
                created_at, updated_at, deleted_at
            )
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, NULL)
            ON CONFLICT(id) DO UPDATE SET
                name = CASE WHEN excluded.updated_at >= projects.updated_at THEN excluded.name ELSE projects.name END,
                description = CASE WHEN excluded.updated_at >= projects.updated_at THEN excluded.description ELSE projects.description END,
                source_mode = CASE WHEN excluded.updated_at >= projects.updated_at THEN excluded.source_mode ELSE projects.source_mode END,
                query_question = CASE WHEN excluded.updated_at >= projects.updated_at THEN COALESCE(excluded.query_question, projects.query_question) ELSE projects.query_question END,
                ai_generated_query = CASE WHEN excluded.updated_at >= projects.updated_at THEN COALESCE(excluded.ai_generated_query, projects.ai_generated_query) ELSE projects.ai_generated_query END,
                executed_query = CASE WHEN excluded.updated_at >= projects.updated_at THEN COALESCE(excluded.executed_query, projects.executed_query) ELSE projects.executed_query END,
                pubmed_hit_count = CASE WHEN excluded.updated_at >= projects.updated_at THEN COALESCE(excluded.pubmed_hit_count, projects.pubmed_hit_count) ELSE projects.pubmed_hit_count END,
                download_limit = CASE WHEN excluded.updated_at >= projects.updated_at THEN excluded.download_limit ELSE projects.download_limit END,
                selected_metrics_json = CASE WHEN excluded.updated_at >= projects.updated_at THEN excluded.selected_metrics_json ELSE projects.selected_metrics_json END,
                include_translation = CASE WHEN excluded.updated_at >= projects.updated_at THEN excluded.include_translation ELSE projects.include_translation END,
                template_id = COALESCE(excluded.template_id, projects.template_id),
                template_version = COALESCE(excluded.template_version, projects.template_version),
                total_prompt_tokens = MAX(projects.total_prompt_tokens, excluded.total_prompt_tokens),
                total_completion_tokens = MAX(projects.total_completion_tokens, excluded.total_completion_tokens),
                estimated_cost_usd = CASE WHEN excluded.updated_at >= projects.updated_at THEN excluded.estimated_cost_usd ELSE projects.estimated_cost_usd END,
                updated_at = MAX(projects.updated_at, excluded.updated_at),
                deleted_at = NULL
            "#,
            params![
                proj.id,
                proj.name,
                proj.description,
                proj.source_mode,
                proj.query_question,
                proj.ai_generated_query,
                proj.executed_query,
                proj.pubmed_hit_count,
                proj.download_limit,
                mapped_tpl,
                proj.template_version,
                proj.selected_metrics_json,
                proj.include_translation,
                safe_status,
                safe_pause_reason,
                proj.total_prompt_tokens,
                proj.total_completion_tokens,
                proj.estimated_cost_usd,
                proj.created_at,
                proj.updated_at,
            ],
        )?;
        valid_project_ids.insert(proj.id);
        imported_projects += 1;
    }

    // 5. Analysis results (remapping paper_id and template_id)
    let mut imported_analysis_results = 0usize;
    let mut valid_analysis_ids = HashSet::new();
    for a in analysis_rows {
        let Some(mapped_paper_id) = paper_id_map.get(&a.paper_id).cloned() else {
            continue;
        };
        let mapped_tpl_id = tpl_id_map
            .get(&a.template_id)
            .cloned()
            .unwrap_or(a.template_id);
        let mapped_proj_id = a
            .project_id
            .filter(|pid| valid_project_ids.contains(pid));
        // P1-5: Sanitize any in-flight 'running' status to 'unknown_billed' on import;
        // H1: Also migrate legacy manual-only rows exported as 'succeeded' -> 'manual_only'.
        let safe_status = if a.status == "running" {
            "unknown_billed".to_string()
        } else if a.status == "succeeded"
            && (a.provider_id.as_deref() == Some("manual") || a.model_id == "manual")
        {
            "manual_only".to_string()
        } else {
            a.status
        };

        tx.execute(
            r#"
            INSERT INTO analysis_results (
                id, paper_id, project_id, template_id, template_version,
                provider_id, model_id, status, attempts,
                raw_response, structured_json, edited_json,
                title_zh, abstract_zh, edited_title_zh, edited_abstract_zh,
                prompt_tokens, completion_tokens, estimated_cost_usd, cost_currency,
                error_code, error_message, next_retry_at,
                created_at, updated_at, deleted_at
            )
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, NULL)
            ON CONFLICT(id) DO UPDATE SET
                status = CASE WHEN excluded.updated_at >= analysis_results.updated_at THEN excluded.status ELSE analysis_results.status END,
                structured_json = COALESCE(excluded.structured_json, analysis_results.structured_json),
                edited_json = CASE WHEN excluded.updated_at >= analysis_results.updated_at THEN excluded.edited_json ELSE analysis_results.edited_json END,
                title_zh = COALESCE(excluded.title_zh, analysis_results.title_zh),
                abstract_zh = COALESCE(excluded.abstract_zh, analysis_results.abstract_zh),
                edited_title_zh = CASE WHEN excluded.updated_at >= analysis_results.updated_at THEN excluded.edited_title_zh ELSE analysis_results.edited_title_zh END,
                edited_abstract_zh = CASE WHEN excluded.updated_at >= analysis_results.updated_at THEN excluded.edited_abstract_zh ELSE analysis_results.edited_abstract_zh END,
                cost_currency = COALESCE(excluded.cost_currency, analysis_results.cost_currency),
                updated_at = MAX(analysis_results.updated_at, excluded.updated_at),
                deleted_at = NULL
            "#,
            params![
                a.id,
                mapped_paper_id,
                mapped_proj_id,
                mapped_tpl_id,
                a.template_version,
                a.provider_id,
                a.model_id,
                safe_status,
                a.attempts,
                a.raw_response,
                a.structured_json,
                a.edited_json,
                a.title_zh,
                a.abstract_zh,
                a.edited_title_zh,
                a.edited_abstract_zh,
                a.prompt_tokens,
                a.completion_tokens,
                a.estimated_cost_usd,
                a.cost_currency,
                a.error_code,
                a.error_message,
                a.next_retry_at,
                a.created_at,
                a.updated_at,
            ],
        )?;
        valid_analysis_ids.insert(a.id);
        imported_analysis_results += 1;
    }

    // 6. Project-paper links (M12: check `(project_id, paper_id)` first and avoid PK collision on remapped papers)
    let mut imported_project_papers = 0usize;
    for pp in project_papers_rows {
        let Some(mapped_paper_id) = paper_id_map.get(&pp.paper_id).cloned() else {
            continue;
        };
        if !valid_project_ids.contains(&pp.project_id) {
            continue;
        }
        let mapped_aid = pp
            .active_analysis_id
            .filter(|aid| valid_analysis_ids.contains(aid));

        let existing_pair: Option<(String, i64)> = tx
            .query_row(
                "SELECT id, updated_at FROM project_papers WHERE project_id = ?1 AND paper_id = ?2",
                params![pp.project_id, mapped_paper_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;

        if let Some((existing_pp_id, _)) = existing_pair {
            tx.execute(
                r#"
                UPDATE project_papers
                SET screening_status = CASE WHEN ?2 >= updated_at THEN ?3 ELSE screening_status END,
                    screening_note = CASE WHEN ?2 >= updated_at THEN ?4 ELSE screening_note END,
                    active_analysis_id = COALESCE(?5, active_analysis_id),
                    reused_from_cache = CASE WHEN ?2 >= updated_at THEN ?6 ELSE reused_from_cache END,
                    updated_at = MAX(updated_at, ?2),
                    deleted_at = NULL
                WHERE id = ?1
                "#,
                params![
                    existing_pp_id,
                    pp.updated_at,
                    pp.screening_status,
                    pp.screening_note,
                    mapped_aid,
                    pp.reused_from_cache,
                ],
            )?;
        } else {
            let pk_taken: bool = tx
                .query_row(
                    "SELECT 1 FROM project_papers WHERE id = ?1",
                    params![pp.id],
                    |_| Ok(true),
                )
                .optional()?
                .unwrap_or(false);
            let safe_pp_id = if pk_taken {
                crate::db::new_id()
            } else {
                pp.id
            };
            tx.execute(
                r#"
                INSERT INTO project_papers (
                    id, project_id, paper_id, source_type, source_file,
                    screening_status, screening_note, active_analysis_id, reused_from_cache,
                    created_at, updated_at, deleted_at
                )
                VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, NULL)
                "#,
                params![
                    safe_pp_id,
                    pp.project_id,
                    mapped_paper_id,
                    pp.source_type,
                    pp.source_file,
                    pp.screening_status,
                    pp.screening_note,
                    mapped_aid,
                    pp.reused_from_cache,
                    pp.created_at,
                    pp.updated_at,
                ],
            )?;
        }
        imported_project_papers += 1;
    }

    // 7. Public providers & public settings (only for full_library backups)
    if manifest.bundle_type == "full_library" {
        for pr in providers_rows {
            tx.execute(
                r#"
                INSERT INTO providers (
                    id, preset, name, base_url, supports_models_api,
                    enabled_models_json, manual_models_json, model_pricing_json,
                    is_enabled, sort_order, created_at, updated_at, deleted_at
                )
                VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, NULL)
                ON CONFLICT(id) DO UPDATE SET
                    name = CASE WHEN excluded.updated_at >= providers.updated_at THEN excluded.name ELSE providers.name END,
                    base_url = CASE WHEN excluded.updated_at >= providers.updated_at THEN excluded.base_url ELSE providers.base_url END,
                    enabled_models_json = CASE WHEN excluded.updated_at >= providers.updated_at THEN excluded.enabled_models_json ELSE providers.enabled_models_json END,
                    manual_models_json = CASE WHEN excluded.updated_at >= providers.updated_at THEN excluded.manual_models_json ELSE providers.manual_models_json END,
                    updated_at = MAX(providers.updated_at, excluded.updated_at),
                    deleted_at = NULL
                "#,
                params![
                    pr.id,
                    pr.preset,
                    pr.name,
                    pr.base_url,
                    pr.supports_models_api,
                    pr.enabled_models_json,
                    pr.manual_models_json,
                    pr.model_pricing_json,
                    pr.is_enabled,
                    pr.sort_order,
                    pr.created_at,
                    pr.updated_at,
                ],
            )?;
        }

        for s in settings_rows {
            if !PUBLIC_SETTING_KEYS.contains(&s.key.as_str()) {
                continue;
            }
            tx.execute(
                r#"
                INSERT INTO app_settings (key, value_json, updated_at)
                VALUES (?1, ?2, ?3)
                ON CONFLICT(key) DO UPDATE SET
                    value_json = CASE WHEN excluded.updated_at >= app_settings.updated_at THEN excluded.value_json ELSE app_settings.value_json END,
                    updated_at = MAX(app_settings.updated_at, excluded.updated_at)
                "#,
                params![s.key, s.value_json, s.updated_at],
            )?;
        }
    }

    tx.commit()?;

    Ok(BackupImportResult {
        bundle_type: manifest.bundle_type,
        imported_papers,
        merged_papers,
        imported_projects,
        imported_templates,
        imported_analysis_results,
        imported_project_papers,
        imported_journal_metrics,
    })
}

// ── Query helpers ─────────────────────────────────────────────────────────

fn query_projects(conn: &Connection, only_id: Option<&str>) -> AppResult<Vec<ProjectRow>> {
    let mut stmt = conn.prepare(
        r#"
        SELECT id, name, description, source_mode, query_question, ai_generated_query,
               executed_query, pubmed_hit_count, download_limit, template_id, template_version,
               selected_metrics_json, include_translation, status, pause_reason, total_prompt_tokens,
               total_completion_tokens, estimated_cost_usd, created_at, updated_at
        FROM projects
        WHERE deleted_at IS NULL AND (?1 IS NULL OR id = ?1)
        ORDER BY created_at ASC
        "#,
    )?;
    let rows = stmt.query_map(params![only_id], |r| {
        Ok(ProjectRow {
            id: r.get(0)?,
            name: r.get(1)?,
            description: r.get(2)?,
            source_mode: r.get(3)?,
            query_question: r.get(4)?,
            ai_generated_query: r.get(5)?,
            executed_query: r.get(6)?,
            pubmed_hit_count: r.get(7)?,
            download_limit: r.get(8)?,
            template_id: r.get(9)?,
            template_version: r.get(10)?,
            selected_metrics_json: r.get(11)?,
            include_translation: r.get(12)?,
            status: r.get(13)?,
            pause_reason: r.get(14)?,
            total_prompt_tokens: r.get(15)?,
            total_completion_tokens: r.get(16)?,
            estimated_cost_usd: r.get(17)?,
            created_at: r.get(18)?,
            updated_at: r.get(19)?,
        })
    })?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

fn query_project_papers(
    conn: &Connection,
    only_project: Option<&str>,
) -> AppResult<Vec<ProjectPaperRow>> {
    let mut stmt = conn.prepare(
        r#"
        SELECT id, project_id, paper_id, source_type, source_file,
               screening_status, screening_note, active_analysis_id, reused_from_cache,
               created_at, updated_at
        FROM project_papers
        WHERE deleted_at IS NULL AND (?1 IS NULL OR project_id = ?1)
        ORDER BY created_at ASC
        "#,
    )?;
    let rows = stmt.query_map(params![only_project], |r| {
        Ok(ProjectPaperRow {
            id: r.get(0)?,
            project_id: r.get(1)?,
            paper_id: r.get(2)?,
            source_type: r.get(3)?,
            source_file: r.get(4)?,
            screening_status: r.get(5)?,
            screening_note: r.get(6)?,
            active_analysis_id: r.get(7)?,
            reused_from_cache: r.get(8)?,
            created_at: r.get(9)?,
            updated_at: r.get(10)?,
        })
    })?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

fn query_papers(
    conn: &Connection,
    only_ids: Option<&HashSet<String>>,
) -> AppResult<Vec<PaperRow>> {
    let mut stmt = conn.prepare(
        r#"
        SELECT id, canonical_pmid, canonical_doi, title_norm, title,
               authors_json, journal_full, journal_abbr, publication_year,
               doi, pmid, keywords_json, abstract_text,
               extra_fields_json, raw_records_json, created_at, updated_at
        FROM papers
        WHERE deleted_at IS NULL
        ORDER BY created_at ASC
        "#,
    )?;
    let rows = stmt.query_map([], |r| {
        Ok(PaperRow {
            id: r.get(0)?,
            canonical_pmid: r.get(1)?,
            canonical_doi: r.get(2)?,
            title_norm: r.get(3)?,
            title: r.get(4)?,
            authors_json: r.get(5)?,
            journal_full: r.get(6)?,
            journal_abbr: r.get(7)?,
            publication_year: r.get(8)?,
            doi: r.get(9)?,
            pmid: r.get(10)?,
            keywords_json: r.get(11)?,
            abstract_text: r.get(12)?,
            extra_fields_json: r.get(13)?,
            raw_records_json: r.get(14)?,
            created_at: r.get(15)?,
            updated_at: r.get(16)?,
        })
    })?;

    let mut out = Vec::new();
    for row in rows {
        let item = row?;
        if let Some(filter_set) = only_ids {
            if !filter_set.contains(&item.id) {
                continue;
            }
        }
        out.push(item);
    }
    Ok(out)
}

fn query_analyses(
    conn: &Connection,
    only_project: Option<&str>,
    active_ids: &HashSet<String>,
) -> AppResult<Vec<AnalysisRow>> {
    let mut stmt = conn.prepare(
        r#"
        SELECT id, paper_id, project_id, template_id, template_version,
               provider_id, model_id, status, attempts,
               raw_response, structured_json, edited_json,
               title_zh, abstract_zh, edited_title_zh, edited_abstract_zh,
               prompt_tokens, completion_tokens, estimated_cost_usd, cost_currency,
               error_code, error_message, next_retry_at, created_at, updated_at
        FROM analysis_results
        WHERE deleted_at IS NULL
        ORDER BY created_at ASC
        "#,
    )?;
    let rows = stmt.query_map([], |r| {
        Ok(AnalysisRow {
            id: r.get(0)?,
            paper_id: r.get(1)?,
            project_id: r.get(2)?,
            template_id: r.get(3)?,
            template_version: r.get(4)?,
            provider_id: r.get(5)?,
            model_id: r.get(6)?,
            status: r.get(7)?,
            attempts: r.get(8)?,
            raw_response: r.get(9)?,
            structured_json: r.get(10)?,
            edited_json: r.get(11)?,
            title_zh: r.get(12)?,
            abstract_zh: r.get(13)?,
            edited_title_zh: r.get(14)?,
            edited_abstract_zh: r.get(15)?,
            prompt_tokens: r.get(16)?,
            completion_tokens: r.get(17)?,
            estimated_cost_usd: r.get(18)?,
            cost_currency: r.get(19)?,
            error_code: r.get(20)?,
            error_message: r.get(21)?,
            next_retry_at: r.get(22)?,
            created_at: r.get(23)?,
            updated_at: r.get(24)?,
        })
    })?;

    let mut out = Vec::new();
    for row in rows {
        let item = row?;
        if let Some(pid) = only_project {
            if item.project_id.as_deref() != Some(pid) && !active_ids.contains(&item.id) {
                continue;
            }
        }
        out.push(item);
    }
    Ok(out)
}

fn query_templates(
    conn: &Connection,
    only_ids: Option<&HashSet<String>>,
) -> AppResult<Vec<TemplateRow>> {
    // M6: Include referenced soft-deleted frozen templates so restored projects never lose template bindings.
    let sql = if only_ids.is_some() {
        r#"
        SELECT id, slug, name, version, is_builtin, description,
               output_language, fields_json, custom_instructions, created_at, updated_at
        FROM templates
        ORDER BY created_at ASC
        "#
    } else {
        r#"
        SELECT id, slug, name, version, is_builtin, description,
               output_language, fields_json, custom_instructions, created_at, updated_at
        FROM templates
        WHERE deleted_at IS NULL
           OR id IN (SELECT DISTINCT template_id FROM projects WHERE deleted_at IS NULL AND template_id IS NOT NULL)
           OR id IN (SELECT DISTINCT template_id FROM analysis_results WHERE deleted_at IS NULL)
        ORDER BY created_at ASC
        "#
    };
    let mut stmt = conn.prepare(sql)?;
    let rows = stmt.query_map([], |r| {
        Ok(TemplateRow {
            id: r.get(0)?,
            slug: r.get(1)?,
            name: r.get(2)?,
            version: r.get(3)?,
            is_builtin: r.get(4)?,
            description: r.get(5)?,
            output_language: r.get(6)?,
            fields_json: r.get(7)?,
            custom_instructions: r.get(8)?,
            created_at: r.get(9)?,
            updated_at: r.get(10)?,
        })
    })?;

    let mut out = Vec::new();
    for row in rows {
        let item = row?;
        if let Some(set) = only_ids {
            if !set.contains(&item.id) {
                continue;
            }
        }
        out.push(item);
    }
    Ok(out)
}

fn query_journal_metrics(
    conn: &Connection,
    only_norms: Option<&HashSet<String>>,
) -> AppResult<Vec<JournalMetricsRow>> {
    let mut stmt = conn.prepare(
        r#"
        SELECT journal_norm, journal_raw, issn,
               official_rank_json, custom_rank_json, metrics_json,
               fetched_at, expires_at, updated_at
        FROM journal_metrics_cache
        ORDER BY journal_norm ASC
        "#,
    )?;
    let rows = stmt.query_map([], |r| {
        Ok(JournalMetricsRow {
            journal_norm: r.get(0)?,
            journal_raw: r.get(1)?,
            issn: r.get(2)?,
            official_rank_json: r.get(3)?,
            custom_rank_json: r.get(4)?,
            metrics_json: r.get(5)?,
            fetched_at: r.get(6)?,
            expires_at: r.get(7)?,
            updated_at: r.get(8)?,
        })
    })?;

    let mut out = Vec::new();
    for row in rows {
        let item = row?;
        if let Some(set) = only_norms {
            if !set.contains(&item.journal_norm) {
                continue;
            }
        }
        out.push(item);
    }
    Ok(out)
}

fn query_public_providers(conn: &Connection) -> AppResult<Vec<PublicProviderRow>> {
    let mut stmt = conn.prepare(
        r#"
        SELECT id, preset, name, base_url, supports_models_api,
               enabled_models_json, manual_models_json, model_pricing_json,
               is_enabled, sort_order, created_at, updated_at
        FROM providers
        WHERE deleted_at IS NULL
        ORDER BY sort_order ASC, created_at ASC
        "#,
    )?;
    let rows = stmt.query_map([], |r| {
        Ok(PublicProviderRow {
            id: r.get(0)?,
            preset: r.get(1)?,
            name: r.get(2)?,
            base_url: r.get(3)?,
            supports_models_api: r.get(4)?,
            enabled_models_json: r.get(5)?,
            manual_models_json: r.get(6)?,
            model_pricing_json: r.get(7)?,
            is_enabled: r.get(8)?,
            sort_order: r.get(9)?,
            created_at: r.get(10)?,
            updated_at: r.get(11)?,
        })
    })?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

fn query_public_settings(conn: &Connection) -> AppResult<Vec<PublicSettingRow>> {
    let mut stmt = conn.prepare("SELECT key, value_json, updated_at FROM app_settings ORDER BY key ASC")?;
    let rows = stmt.query_map([], |r| {
        Ok(PublicSettingRow {
            key: r.get(0)?,
            value_json: r.get(1)?,
            updated_at: r.get(2)?,
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        let item = row?;
        if PUBLIC_SETTING_KEYS.contains(&item.key.as_str()) {
            out.push(item);
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{migrations, new_id, now_ms, repo, seeds};
    use crate::dedup::ingest_papers_batch;
    use crate::easyscholar::{
        get_project_journal_metrics_map, parse_easyscholar_response, save_cached_journal_metrics,
    };
    use crate::models::{CreateProjectInput, PaperCandidate, ProjectPaperFilter};
    use crate::review::{list_review_papers, save_paper_analysis_edits, update_paper_screening};
    use crate::secrets::{
        provider_secret_name, SecretManager, EASYSCHOLAR_SECRET_KEY, PUBMED_API_KEY_SECRET,
    };
    use serde_json::json;
    use tempfile::tempdir;

    fn fresh_conn() -> Connection {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        migrations::run_migrations(&mut conn).unwrap();
        seeds::seed_builtin_templates(&mut conn).unwrap();
        conn
    }

    #[tokio::test]
    async fn backup_archive_contains_zero_secrets_and_restores_100_percent_into_clean_db() {
        let dir = tempdir().unwrap();
        let mut src_conn = fresh_conn();

        // Store real secrets in SecretManager so we can assert none ever leak into the ZIP!
        let secrets = SecretManager::new_vault_only_for_test(dir.path().to_path_buf()).unwrap();
        let prov = repo::upsert_provider(
            &mut src_conn,
            repo::UpsertProviderParams {
                id: None,
                preset: "siliconflow".into(),
                name: "硅基流动".into(),
                base_url: "https://api.siliconflow.cn/v1".into(),
                supports_models_api: true,
                enabled_models: vec!["Qwen/Qwen2.5-7B-Instruct".into()],
                manual_models: vec![],
                model_pricing: Default::default(),
                is_enabled: true,
                sort_order: None,
            },
        )
        .unwrap();

        let provider_key = "sk-TOPSECRET-PROVIDER-KEY-987654";
        let ncbi_key = "ncbi-TOPSECRET-KEY-555444";
        let es_key = "es-TOPSECRET-KEY-111222";
        secrets
            .set_secret(provider_secret_name(&prov.id), provider_key.into())
            .await
            .unwrap();
        secrets
            .set_secret(PUBMED_API_KEY_SECRET.into(), ncbi_key.into())
            .await
            .unwrap();
        secrets
            .set_secret(EASYSCHOLAR_SECRET_KEY.into(), es_key.into())
            .await
            .unwrap();

        // Populate rich project, paper, metrics, screening, AI analysis + manual edit
        let proj = projects::create_project(
            &mut src_conn,
            CreateProjectInput {
                name: "临床研究主库".into(),
                description: "完整迁移测试".into(),
                source_mode: Some("local_import".into()),
                template_id: None,
                download_limit: Some(30),
                selected_metrics: vec!["sciif".into(), "xdu".into()],
                ..Default::default()
            },
        )
        .unwrap();

        ingest_papers_batch(
            &mut src_conn,
            &proj.id,
            vec![PaperCandidate {
                pmid: Some("40001".into()),
                doi: Some("10.1000/backup-1".into()),
                title: "Backup Roundtrip Paper".into(),
                authors: vec!["Lin, Mei".into()],
                journal_full: Some("Nature".into()),
                journal_abbr: Some("Nature".into()),
                publication_year: Some(2025),
                keywords: vec!["Backup".into()],
                abstract_text: Some("Complete abstract for restore.".into()),
                extra_fields: Default::default(),
                raw_record: None,
                source_type: "wos".into(),
                source_file: Some("wos.xlsx".into()),
            }],
        )
        .unwrap();

        let m = parse_easyscholar_response(
            "Nature",
            &json!({"code":200,"data":{"officialRank":{"all":{"sciif":"50.5","xdu":"西电A类"}}}}),
        )
        .unwrap();
        save_cached_journal_metrics(&src_conn, &m).unwrap();

        let papers = projects::list_project_papers(&src_conn, &proj.id, Default::default()).unwrap();
        let paper_id = papers[0].paper_id.clone();

        update_paper_screening(
            &mut src_conn,
            &proj.id,
            std::slice::from_ref(&paper_id),
            "include",
            Some("迁移后必须保留此备注".into()),
        )
        .unwrap();

        let aid = new_id();
        let now = now_ms();
        src_conn
            .execute(
                "INSERT INTO analysis_results (id, paper_id, project_id, template_id, template_version, model_id, status, attempts, raw_response, structured_json, title_zh, abstract_zh, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, 'Qwen/Qwen2.5-7B-Instruct', 'succeeded', 1, 'raw-out', '{\"core_conclusion\":\"AI\"}', 'AI备份标题译文', 'AI备份摘要译文', ?6, ?6)",
                params![
                    aid,
                    paper_id,
                    proj.id,
                    proj.template_id.as_deref().unwrap(),
                    proj.template_version.unwrap(),
                    now
                ],
            )
            .unwrap();
        src_conn
            .execute(
                "UPDATE project_papers SET active_analysis_id = ?2 WHERE project_id = ?1 AND paper_id = ?3",
                params![proj.id, aid, paper_id],
            )
            .unwrap();
        save_paper_analysis_edits(
            &mut src_conn,
            &proj.id,
            &paper_id,
            Some(json!({"core_conclusion": "人工精修结论"})),
            Some("人工精修标题译文".into()),
            Some("人工精修摘要译文".into()),
        )
        .unwrap();

        // Export full backup & single project bundle
        let full_zip = dir.path().join("full.scholarmind.zip");
        let single_zip = dir.path().join("project.scholarmind.zip");
        let exp_full = export_full_backup(&src_conn, &full_zip).unwrap();
        let exp_single = export_project_bundle(&src_conn, &proj.id, &single_zip).unwrap();
        assert!(!exp_full.contains_secrets);
        assert!(!exp_single.contains_secrets);

        // STRICT SECURITY ASSERTION: verify every single file in BOTH ZIPs contains ZERO secrets!
        for zip_path in [&full_zip, &single_zip] {
            let mut archive = ZipArchive::new(File::open(zip_path).unwrap()).unwrap();
            for i in 0..archive.len() {
                let mut f = archive.by_index(i).unwrap();
                let mut content = String::new();
                f.read_to_string(&mut content).unwrap();
                assert!(!content.contains(provider_key), "provider key leaked into backup!");
                assert!(!content.contains(ncbi_key), "NCBI key leaked into backup!");
                assert!(!content.contains(es_key), "EasyScholar key leaked into backup!");
            }
        }

        // Inspect archive & verify SHA-256 passes
        let preview = inspect_backup_archive(&full_zip).unwrap();
        assert!(preview.checksum_verified);
        assert_eq!(preview.counts.papers, 1);
        assert_eq!(preview.counts.projects, 1);

        // Restore into a BRAND-NEW empty DB -> 100% lossless restoration!
        let mut clean_conn = fresh_conn();
        let imp = import_backup_archive(&mut clean_conn, &full_zip).unwrap();
        assert_eq!(imp.imported_papers, 1);
        assert_eq!(imp.imported_projects, 1);
        assert_eq!(imp.imported_analysis_results, 1);
        assert_eq!(imp.imported_journal_metrics, 1);

        let restored_projects = projects::list_projects(&clean_conn).unwrap();
        assert_eq!(restored_projects.len(), 1);
        assert_eq!(restored_projects[0].name, "临床研究主库");
        assert_eq!(restored_projects[0].include_count, 1);

        let restored_rows =
            list_review_papers(&clean_conn, &proj.id, &ProjectPaperFilter::default()).unwrap();
        assert_eq!(restored_rows.len(), 1);
        assert_eq!(restored_rows[0].screening_status, "include");
        assert_eq!(
            restored_rows[0].screening_note.as_deref(),
            Some("迁移后必须保留此备注")
        );
        assert!(restored_rows[0].is_edited);
        assert_eq!(
            restored_rows[0]
                .effective_fields
                .get("core_conclusion")
                .map(String::as_str),
            Some("人工精修结论")
        );
        // Verify all 4 translation columns survived backup/restore roundtrip
        assert_eq!(
            restored_rows[0].ai_title_zh.as_deref(),
            Some("AI备份标题译文")
        );
        assert_eq!(
            restored_rows[0].ai_abstract_zh.as_deref(),
            Some("AI备份摘要译文")
        );
        assert_eq!(
            restored_rows[0].edited_title_zh.as_deref(),
            Some("人工精修标题译文")
        );
        assert_eq!(
            restored_rows[0].edited_abstract_zh.as_deref(),
            Some("人工精修摘要译文")
        );
        assert_eq!(
            restored_rows[0].title_zh.as_deref(),
            Some("人工精修标题译文")
        );
        assert_eq!(
            restored_rows[0].abstract_zh.as_deref(),
            Some("人工精修摘要译文")
        );

        let restored_metrics = get_project_journal_metrics_map(&clean_conn, &proj.id).unwrap();
        assert_eq!(
            restored_metrics
                .values()
                .next()
                .unwrap()
                .metrics
                .get("xdu")
                .map(String::as_str),
            Some("西电A类")
        );

        // Idempotent merge test: re-importing single_zip into already-populated DB causes 0 errors & 0 duplicates
        let merge_res = import_backup_archive(&mut clean_conn, &single_zip).unwrap();
        assert_eq!(merge_res.imported_papers, 0);
        assert_eq!(merge_res.merged_papers, 1);
        assert_eq!(projects::list_projects(&clean_conn).unwrap().len(), 1);

        // Tamper detection test: corrupt a file in zip -> SHA-256 check MUST reject!
        let tampered_zip = dir.path().join("tampered.scholarmind.zip");
        {
            let mut src_zip = ZipArchive::new(File::open(&single_zip).unwrap()).unwrap();
            let mut dst_zip = ZipWriter::new(File::create(&tampered_zip).unwrap());
            let opts = SimpleFileOptions::default();
            for i in 0..src_zip.len() {
                let mut f = src_zip.by_index(i).unwrap();
                let mut data = Vec::new();
                f.read_to_end(&mut data).unwrap();
                dst_zip.start_file(f.name(), opts).unwrap();
                if f.name() == "papers.jsonl" {
                    data.extend_from_slice(b" "); // tamper 1 byte!
                }
                dst_zip.write_all(&data).unwrap();
            }
            dst_zip.finish().unwrap();
        }
        assert!(inspect_backup_archive(&tampered_zip).is_err());
        assert!(import_backup_archive(&mut clean_conn, &tampered_zip).is_err());

        // P1-5: Soft-deleted paper + soft-deleted custom template must resurrect cleanly on backup restore
        let custom_tpl = crate::templates::save_template(
            &mut src_conn,
            crate::models::SaveTemplateInput {
                id: None,
                slug: Some("lab-custom-tpl".into()),
                name: "课题组自定义模板".into(),
                description: "测试复活".into(),
                output_language: "zh-CN".into(),
                fields: vec![crate::models::TemplateField {
                    key: "finding".into(),
                    label: "发现".into(),
                    description: "核心发现".into(),
                    data_type: "text".into(),
                    required: true,
                }],
                custom_instructions: None,
            },
        )
        .unwrap();
        let full_zip2 = dir.path().join("full2.scholarmind.zip");
        export_full_backup(&src_conn, &full_zip2).unwrap();

        // Soft-delete both the custom template and the paper in src_conn, then re-import backup!
        crate::templates::delete_template(&mut src_conn, &custom_tpl.id).unwrap();
        src_conn
            .execute(
                "UPDATE papers SET deleted_at = ?2, updated_at = ?2 WHERE id = ?1",
                params![paper_id, now_ms() + 10_000],
            )
            .unwrap();
        let res_revive = import_backup_archive(&mut src_conn, &full_zip2).unwrap();
        assert!(res_revive.imported_papers >= 1);
        assert!(crate::templates::get_template(&src_conn, &custom_tpl.id).is_ok());

        // P1-5: Illegal filename in manifest checksums must be rejected
        let bad_name_zip = dir.path().join("bad-name.scholarmind.zip");
        {
            let mut z = ZipWriter::new(File::create(&bad_name_zip).unwrap());
            let opts = SimpleFileOptions::default();
            let bad_manifest = json!({
                "formatVersion": 1,
                "appVersion": "1.0.0",
                "exportedAt": "2026-01-01T00:00:00Z",
                "bundleType": "full_library",
                "containsSecrets": false,
                "projectName": null,
                "counts": {
                    "papers": 0, "projects": 0, "projectPapers": 0, "templates": 0,
                    "analysisResults": 0, "journalMetricsCache": 0, "providers": 0, "appSettings": 0
                },
                "checksums": { "../escape.jsonl": "0000" }
            });
            z.start_file("manifest.json", opts).unwrap();
            z.write_all(bad_manifest.to_string().as_bytes()).unwrap();
            z.finish().unwrap();
        }
        assert!(inspect_backup_archive(&bad_name_zip).is_err());

        // Backward compatibility: legacy v1 backup archive without translation fields imports cleanly!
        let legacy_v1_zip = dir.path().join("legacy_v1.scholarmind.zip");
        {
            let mut src_zip = ZipArchive::new(File::open(&single_zip).unwrap()).unwrap();
            let mut entries: Vec<(String, Vec<u8>)> = Vec::new();
            for i in 0..src_zip.len() {
                let mut f = src_zip.by_index(i).unwrap();
                let name = f.name().to_string();
                if name == "manifest.json" {
                    continue;
                }
                let mut data = Vec::new();
                f.read_to_end(&mut data).unwrap();
                if name == "analysis_results.jsonl" || name == "projects.jsonl" {
                    let text = String::from_utf8(data).unwrap();
                    let stripped: Vec<String> = text
                        .lines()
                        .filter(|l| !l.trim().is_empty())
                        .map(|l| {
                            let mut val: serde_json::Value = serde_json::from_str(l).unwrap();
                            if let Some(obj) = val.as_object_mut() {
                                obj.remove("title_zh");
                                obj.remove("abstract_zh");
                                obj.remove("edited_title_zh");
                                obj.remove("edited_abstract_zh");
                                obj.remove("include_translation");
                            }
                            serde_json::to_string(&val).unwrap()
                        })
                        .collect();
                    data = format!("{}\n", stripped.join("\n")).into_bytes();
                }
                entries.push((name, data));
            }
            let mut checksums = HashMap::new();
            for (name, data) in &entries {
                checksums.insert(name.clone(), sha256_hex(data));
            }
            let manifest = BackupManifest {
                format_version: BACKUP_FORMAT_VERSION,
                app_version: "1.0.0".into(),
                exported_at: "2025-12-01T00:00:00Z".into(),
                bundle_type: "single_project".into(),
                contains_secrets: false,
                project_name: Some("Legacy V1 Bundle".into()),
                counts: BackupEntityCounts {
                    papers: 1,
                    projects: 1,
                    project_papers: 1,
                    templates: 1,
                    analysis_results: 1,
                    journal_metrics_cache: 1,
                    providers: 0,
                    app_settings: 0,
                },
                checksums,
            };
            let mut z = ZipWriter::new(File::create(&legacy_v1_zip).unwrap());
            let opts = SimpleFileOptions::default();
            z.start_file("manifest.json", opts).unwrap();
            z.write_all(&serde_json::to_vec(&manifest).unwrap())
                .unwrap();
            for (name, data) in entries {
                z.start_file(&name, opts).unwrap();
                z.write_all(&data).unwrap();
            }
            z.finish().unwrap();
        }
        let mut v1_restore_conn = fresh_conn();
        let v1_res = import_backup_archive(&mut v1_restore_conn, &legacy_v1_zip).unwrap();
        assert_eq!(v1_res.imported_analysis_results, 1);
        let v1_rows = list_review_papers(
            &v1_restore_conn,
            &proj.id,
            &ProjectPaperFilter::default(),
        )
        .unwrap();
        assert_eq!(v1_rows.len(), 1);
        assert!(v1_rows[0].title_zh.is_none());
        assert!(v1_rows[0].abstract_zh.is_none());
    }

    #[test]
    fn m12_reimport_syncs_project_metadata_avoids_pp_pk_collision_and_preserves_screening_setting() {
        let dir = tempdir().unwrap();
        let mut src = fresh_conn();

        // Set enable_screening_mode = true so we verify it roundtrips in full backup
        repo::save_app_settings_patch(
            &mut src,
            repo::SettingsPatch {
                query_generation_slot: None,
                batch_analysis_slot: None,
                pubmed_email: None,
                pubmed_tool: None,
                default_concurrency: None,
                default_timeout_secs: None,
                default_download_limit: None,
                disable_thinking_for_reasoning_models: None,
                include_translation_in_analysis: Some(false),
                enable_screening_mode: Some(true),
                theme: None,
                language: None,
                onboarding_completed: None,
                auto_check_updates: None,
                update_feed_url: None,
            },
        )
        .unwrap();

        let proj = projects::create_project(
            &mut src,
            CreateProjectInput {
                name: "Meta Sync Project".into(),
                source_mode: Some("pubmed_online".into()),
                ..Default::default()
            },
        )
        .unwrap();

        ingest_papers_batch(
            &mut src,
            &proj.id,
            vec![PaperCandidate {
                pmid: Some("55501".into()),
                doi: Some("10.1000/m12-p1".into()),
                title: "M12 Paper One".into(),
                authors: vec!["Alice".into()],
                journal_full: Some("Nature".into()),
                journal_abbr: None,
                publication_year: Some(2025),
                keywords: vec![],
                abstract_text: Some("Abstract".into()),
                extra_fields: Default::default(),
                raw_record: None,
                source_type: "pubmed_online".into(),
                source_file: None,
            }],
        )
        .unwrap();

        // P2-B: Explicitly backdate user preferences to simulate an older machine backup
        // being restored onto a brand-new machine whose migrations just ran.
        src.execute(
            "UPDATE app_settings SET updated_at = 1700000000000 WHERE key IN ('enable_screening_mode', 'include_translation_in_analysis')",
            [],
        )
        .unwrap();

        // Export initial snapshot (v1 of project) and import into dst
        let zip1 = dir.path().join("m12_v1.scholarmind.zip");
        export_full_backup(&src, &zip1).unwrap();
        let mut dst = fresh_conn();
        import_backup_archive(&mut dst, &zip1).unwrap();
        let restored_settings = repo::load_app_settings(&dst, false, false).unwrap();
        assert!(
            restored_settings.enable_screening_mode,
            "P2-B: older backup enable_screening_mode=true must override default seed row"
        );
        assert!(
            !restored_settings.include_translation_in_analysis,
            "P2-B: older backup include_translation_in_analysis=false must override default seed row"
        );

        // Now update metadata on src (executed_query, pubmed_hit_count, tokens, cost) with newer updated_at
        let newer_ts = now_ms() + 10_000;
        src.execute(
            r#"
            UPDATE projects
            SET executed_query = '"gut microbiota"[TiAb]',
                pubmed_hit_count = 321,
                total_prompt_tokens = 9900,
                total_completion_tokens = 3300,
                estimated_cost_usd = 1.25,
                updated_at = ?2
            WHERE id = ?1
            "#,
            params![proj.id, newer_ts],
        )
        .unwrap();

        // Also add a second paper on src whose project_papers.id we force to collide with an unrelated row on dst!
        ingest_papers_batch(
            &mut src,
            &proj.id,
            vec![PaperCandidate {
                pmid: Some("55502".into()),
                doi: Some("10.1000/m12-p2".into()),
                title: "M12 Paper Two".into(),
                authors: vec!["Bob".into()],
                journal_full: None,
                journal_abbr: None,
                publication_year: Some(2025),
                keywords: vec![],
                abstract_text: None,
                extra_fields: Default::default(),
                raw_record: None,
                source_type: "pubmed_online".into(),
                source_file: None,
            }],
        )
        .unwrap();
        let p2_pp_id: String = src
            .query_row(
                "SELECT pp.id FROM project_papers pp INNER JOIN papers pa ON pa.id = pp.paper_id WHERE pa.canonical_pmid = '55502'",
                [],
                |r| r.get(0),
            )
            .unwrap();

        // On dst, occupy `p2_pp_id` with a different project/paper pair to trigger PK collision!
        let other_proj = projects::create_project(
            &mut dst,
            CreateProjectInput {
                name: "Other DST Project".into(),
                source_mode: Some("local_import".into()),
                ..Default::default()
            },
        )
        .unwrap();
        let p1_id: String = dst
            .query_row("SELECT id FROM papers WHERE canonical_pmid = '55501'", [], |r| r.get(0))
            .unwrap();
        dst.execute(
            "INSERT INTO project_papers (id, project_id, paper_id, source_type, screening_status, created_at, updated_at)
             VALUES (?1, ?2, ?3, 'local_import', 'unreviewed', 1, 1)",
            params![p2_pp_id, other_proj.id, p1_id],
        )
        .unwrap();

        // Export v2 from src and merge into dst -> MUST succeed with 0 PK collision and updated metadata!
        let zip2 = dir.path().join("m12_v2.scholarmind.zip");
        export_project_bundle(&src, &proj.id, &zip2).unwrap();
        let merged = import_backup_archive(&mut dst, &zip2).unwrap();
        assert_eq!(merged.imported_project_papers, 2);

        let updated_proj = projects::get_project_summary(&dst, &proj.id).unwrap();
        assert_eq!(
            updated_proj.executed_query.as_deref(),
            Some("\"gut microbiota\"[TiAb]")
        );
        assert_eq!(updated_proj.pubmed_hit_count, Some(321));
        assert_eq!(updated_proj.paper_count, 2);
        let (pt, ct, cost): (i64, i64, f64) = dst
            .query_row(
                "SELECT total_prompt_tokens, total_completion_tokens, estimated_cost_usd FROM projects WHERE id = ?1",
                params![proj.id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(pt, 9900);
        assert_eq!(ct, 3300);
        assert!((cost - 1.25).abs() < 1e-6);
    }
}
