use std::collections::{HashMap, HashSet};

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{Map, Value};

use crate::db::{new_id, now_ms};
use crate::error::AppResult;
use crate::models::PaperCandidate;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct BatchIngestStats {
    pub total_parsed: usize,
    pub inserted_new: usize,
    pub deduplicated_merged: usize,
    pub reused_cache: usize,
}

#[derive(Debug, Clone)]
struct ExistingPaperRow {
    id: String,
    canonical_pmid: Option<String>,
    canonical_doi: Option<String>,
    title_norm: String,
    title: String,
    authors: Vec<String>,
    journal_full: Option<String>,
    journal_abbr: Option<String>,
    publication_year: Option<i64>,
    doi: Option<String>,
    pmid: Option<String>,
    keywords: Vec<String>,
    abstract_text: Option<String>,
    extra_fields: Map<String, Value>,
    raw_records: Vec<String>,
}

pub fn normalize_pmid(raw: Option<&str>) -> Option<String> {
    let text = raw?.trim();
    if text.is_empty() {
        return None;
    }
    let stripped = if text.len() >= 5 && text[..5].eq_ignore_ascii_case("pmid:") {
        text[5..].trim()
    } else {
        text
    };
    // P0-4: Strict PMID validation — reject multi-segment non-PMID identifiers such as
    // Scopus EID (`2-s2.0-85123456789`), WoS UT (`WOS:00123...`), or PII (`S01406736...`).
    if stripped.is_empty()
        || stripped.len() > 12
        || !stripped.chars().all(|c| c.is_ascii_digit())
    {
        None
    } else {
        Some(stripped.to_string())
    }
}

pub fn normalize_doi(raw: Option<&str>) -> Option<String> {
    let mut s = raw?.trim().to_ascii_lowercase();
    if s.is_empty() {
        return None;
    }
    for prefix in [
        "https://doi.org/",
        "http://doi.org/",
        "https://dx.doi.org/",
        "http://dx.doi.org/",
        "doi.org/",
        "doi:",
    ] {
        if let Some(rest) = s.strip_prefix(prefix) {
            s = rest.trim().to_string();
        }
    }
    s = s.trim_end_matches(['.', ',', ';', ')']).trim().to_string();
    if let Some(rest) = s.strip_suffix("[doi]") {
        s = rest.trim().to_string();
    }
    s = s.trim_end_matches(['.', ',', ';', ')']).trim().to_string();
    if s.is_empty() || !s.contains('/') {
        None
    } else {
        Some(s)
    }
}

pub fn normalize_title(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut prev_space = true;
    for ch in raw.chars() {
        if ch.is_alphanumeric() {
            for lower in ch.to_lowercase() {
                out.push(lower);
            }
            prev_space = false;
        } else if !prev_space {
            out.push(' ');
            prev_space = true;
        }
    }
    out.trim().to_string()
}

pub fn normalize_simple(raw: Option<&str>) -> Option<String> {
    let s = normalize_title(raw?);
    if s.is_empty() {
        None
    } else {
        Some(s)
    }
}

pub fn tokenize(text: &str) -> HashSet<String> {
    text.split_whitespace()
        .filter(|tok| tok.chars().count() > 1)
        .map(str::to_string)
        .collect()
}

pub fn token_jaccard(left_norm: &str, right_norm: &str) -> f64 {
    let left = tokenize(left_norm);
    let right = tokenize(right_norm);
    if left.is_empty() || right.is_empty() {
        return 0.0;
    }
    let inter = left.intersection(&right).count();
    let union = left.union(&right).count();
    if union == 0 {
        0.0
    } else {
        inter as f64 / union as f64
    }
}

pub fn authors_overlap(left: &[String], right: &[String]) -> bool {
    let left_joined = left.join(" ");
    let right_joined = right.join(" ");
    let left_tokens = tokenize(&normalize_title(&left_joined));
    let right_tokens = tokenize(&normalize_title(&right_joined));
    if left_tokens.is_empty() || right_tokens.is_empty() {
        return false;
    }
    left_tokens.intersection(&right_tokens).next().is_some()
}

pub fn extract_year(raw: &str) -> Option<i64> {
    let bytes = raw.as_bytes();
    if bytes.len() < 4 {
        return None;
    }
    for win in bytes.windows(4) {
        if win.iter().all(|b| b.is_ascii_digit()) {
            if let Ok(s) = std::str::from_utf8(win) {
                if let Ok(year) = s.parse::<i64>() {
                    if (1800..=2100).contains(&year) {
                        return Some(year);
                    }
                }
            }
        }
    }
    None
}

fn best_journal_norm(full: Option<&str>, abbr: Option<&str>) -> Option<String> {
    normalize_simple(full).or_else(|| normalize_simple(abbr))
}

#[allow(clippy::too_many_arguments)]
pub fn is_semantic_duplicate(
    left_title_norm: &str,
    left_year: Option<i64>,
    left_authors: &[String],
    left_journal_norm: Option<&str>,
    right_title_norm: &str,
    right_year: Option<i64>,
    right_authors: &[String],
    right_journal_norm: Option<&str>,
) -> bool {
    if left_title_norm.is_empty() || right_title_norm.is_empty() {
        return false;
    }
    if left_title_norm == right_title_norm {
        return true;
    }
    let jaccard = token_jaccard(left_title_norm, right_title_norm);
    if jaccard >= 0.92 {
        return true;
    }
    let same_year = left_year.is_some() && left_year == right_year;
    let author_hit = authors_overlap(left_authors, right_authors);
    if jaccard >= 0.85 && (same_year || author_hit) {
        return true;
    }
    let same_journal = left_journal_norm.is_some() && left_journal_norm == right_journal_norm;
    jaccard >= 0.78 && same_year && author_hit && same_journal
}

fn pick_better_opt(existing: Option<String>, incoming: Option<String>) -> Option<String> {
    match (existing, incoming) {
        (None, Some(b)) if !b.trim().is_empty() => Some(b.trim().to_string()),
        (Some(a), None) if !a.trim().is_empty() => Some(a.trim().to_string()),
        (Some(a), Some(b)) => {
            let a_t = a.trim();
            let b_t = b.trim();
            if a_t.is_empty() && b_t.is_empty() {
                None
            } else if b_t.chars().count() > a_t.chars().count() {
                Some(b_t.to_string())
            } else {
                Some(a_t.to_string())
            }
        }
        _ => None,
    }
}

fn pick_better_authors(existing: &[String], incoming: &[String]) -> Vec<String> {
    if incoming.is_empty() {
        return existing.to_vec();
    }
    if existing.is_empty() {
        return incoming.to_vec();
    }
    let existing_len: usize = existing.iter().map(|s| s.chars().count()).sum();
    let incoming_len: usize = incoming.iter().map(|s| s.chars().count()).sum();
    if incoming.len() > existing.len()
        || (incoming.len() == existing.len() && incoming_len > existing_len)
    {
        incoming.to_vec()
    } else {
        existing.to_vec()
    }
}

fn merge_keywords(existing: &[String], incoming: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for kw in existing.iter().chain(incoming.iter()) {
        let trimmed = kw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let key = trimmed.to_ascii_lowercase();
        if seen.insert(key) {
            out.push(trimmed.to_string());
        }
    }
    out
}

fn merge_extra_fields(target: &mut Map<String, Value>, incoming: &Map<String, Value>) {
    for (k, v) in incoming {
        let is_empty_val = match v {
            Value::Null => true,
            Value::String(s) => s.trim().is_empty(),
            Value::Array(arr) => arr.is_empty(),
            _ => false,
        };
        if is_empty_val {
            continue;
        }
        match target.get(k) {
            None | Some(Value::Null) => {
                target.insert(k.clone(), v.clone());
            }
            Some(Value::String(existing_s)) => {
                if let Value::String(new_s) = v {
                    if new_s.trim().chars().count() > existing_s.trim().chars().count() {
                        target.insert(k.clone(), v.clone());
                    }
                }
            }
            _ => {}
        }
    }
}

fn merge_raw_records(target: &mut Vec<String>, incoming: Option<&str>) {
    let Some(raw) = incoming.map(str::trim).filter(|s| !s.is_empty()) else {
        return;
    };
    if target.len() >= 3 {
        return;
    }
    if !target.iter().any(|item| item == raw) {
        target.push(raw.to_string());
    }
}

pub fn merge_candidates_in_batch(candidates: Vec<PaperCandidate>) -> Vec<PaperCandidate> {
    let mut merged: Vec<PaperCandidate> = Vec::new();
    let mut pmid_idx: HashMap<String, usize> = HashMap::new();
    let mut doi_idx: HashMap<String, usize> = HashMap::new();
    let mut title_idx: HashMap<String, usize> = HashMap::new();

    for mut cand in candidates {
        cand.title = cand.title.trim().to_string();
        let c_pmid = normalize_pmid(cand.pmid.as_deref());
        let c_doi = normalize_doi(cand.doi.as_deref());
        let c_title_norm = normalize_title(&cand.title);
        if c_title_norm.is_empty() && c_pmid.is_none() && c_doi.is_none() {
            continue;
        }
        let c_journal_norm =
            best_journal_norm(cand.journal_full.as_deref(), cand.journal_abbr.as_deref());

        let mut hit = c_pmid.as_ref().and_then(|p| pmid_idx.get(p).copied());
        if hit.is_none() {
            hit = c_doi.as_ref().and_then(|d| doi_idx.get(d).copied());
        }
        if hit.is_none() && !c_title_norm.is_empty() {
            hit = title_idx.get(&c_title_norm).copied();
        }
        if hit.is_none() && !c_title_norm.is_empty() {
            for (idx, existing) in merged.iter().enumerate() {
                let e_title_norm = normalize_title(&existing.title);
                let e_journal_norm = best_journal_norm(
                    existing.journal_full.as_deref(),
                    existing.journal_abbr.as_deref(),
                );
                if is_semantic_duplicate(
                    &e_title_norm,
                    existing.publication_year,
                    &existing.authors,
                    e_journal_norm.as_deref(),
                    &c_title_norm,
                    cand.publication_year,
                    &cand.authors,
                    c_journal_norm.as_deref(),
                ) {
                    hit = Some(idx);
                    break;
                }
            }
        }

        if let Some(idx) = hit {
            let target = &mut merged[idx];
            if cand.title.chars().count() > target.title.chars().count() {
                target.title = cand.title.clone();
            }
            target.pmid = pick_better_opt(target.pmid.take(), c_pmid.clone().or(cand.pmid));
            target.doi = pick_better_opt(target.doi.take(), c_doi.clone().or(cand.doi));
            target.authors = pick_better_authors(&target.authors, &cand.authors);
            target.journal_full = pick_better_opt(target.journal_full.take(), cand.journal_full);
            target.journal_abbr = pick_better_opt(target.journal_abbr.take(), cand.journal_abbr);
            if target.publication_year.is_none() {
                target.publication_year = cand.publication_year;
            }
            target.keywords = merge_keywords(&target.keywords, &cand.keywords);
            target.abstract_text =
                pick_better_opt(target.abstract_text.take(), cand.abstract_text);
            merge_extra_fields(&mut target.extra_fields, &cand.extra_fields);
            if target.raw_record.is_none() {
                target.raw_record = cand.raw_record;
            }

            if let Some(p) = normalize_pmid(target.pmid.as_deref()) {
                pmid_idx.insert(p, idx);
            }
            if let Some(d) = normalize_doi(target.doi.as_deref()) {
                doi_idx.insert(d, idx);
            }
            let tn = normalize_title(&target.title);
            if !tn.is_empty() {
                title_idx.insert(tn, idx);
            }
        } else {
            let idx = merged.len();
            if let Some(p) = c_pmid {
                cand.pmid = Some(p.clone());
                pmid_idx.insert(p, idx);
            }
            if let Some(d) = c_doi {
                cand.doi = Some(d.clone());
                doi_idx.insert(d, idx);
            }
            if !c_title_norm.is_empty() {
                title_idx.insert(c_title_norm, idx);
            }
            merged.push(cand);
        }
    }

    merged
}

fn load_existing_papers(conn: &Connection) -> AppResult<Vec<ExistingPaperRow>> {
    let mut stmt = conn.prepare(
        r#"
        SELECT id, canonical_pmid, canonical_doi, title_norm, title,
               authors_json, journal_full, journal_abbr, publication_year,
               doi, pmid, keywords_json, abstract_text,
               extra_fields_json, raw_records_json
        FROM papers
        WHERE deleted_at IS NULL
        "#,
    )?;

    let rows = stmt.query_map([], |row| {
        let authors_json: String = row.get(5)?;
        let keywords_json: String = row.get(11)?;
        let extra_json: String = row.get(13)?;
        let raw_json: String = row.get(14)?;

        let authors: Vec<String> = serde_json::from_str(&authors_json).unwrap_or_default();
        let keywords: Vec<String> = serde_json::from_str(&keywords_json).unwrap_or_default();
        let extra_fields: Map<String, Value> =
            serde_json::from_str(&extra_json).unwrap_or_default();
        let raw_records: Vec<String> = serde_json::from_str(&raw_json).unwrap_or_default();

        Ok(ExistingPaperRow {
            id: row.get(0)?,
            canonical_pmid: row.get(1)?,
            canonical_doi: row.get(2)?,
            title_norm: row.get(3)?,
            title: row.get(4)?,
            authors,
            journal_full: row.get(6)?,
            journal_abbr: row.get(7)?,
            publication_year: row.get(8)?,
            doi: row.get(9)?,
            pmid: row.get(10)?,
            keywords,
            abstract_text: row.get(12)?,
            extra_fields,
            raw_records,
        })
    })?;

    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

fn find_reusable_analysis_id(
    conn: &Connection,
    paper_id: &str,
    template_id: Option<&str>,
    template_version: Option<i64>,
) -> AppResult<Option<String>> {
    let (Some(tid), Some(tver)) = (template_id, template_version) else {
        return Ok(None);
    };
    conn.query_row(
        r#"
        SELECT id
        FROM analysis_results
        WHERE paper_id = ?1
          AND template_id = ?2
          AND template_version = ?3
          AND status = 'succeeded'
          AND deleted_at IS NULL
        ORDER BY updated_at DESC
        LIMIT 1
        "#,
        params![paper_id, tid, tver],
        |row| row.get(0),
    )
    .optional()
    .map_err(Into::into)
}

/// Ingests a batch of parsed paper candidates into `papers` + `project_papers`
/// in a SINGLE SQLite transaction with 3-tier deduplication, intelligent field
/// merging, and automatic cross-project same-template cache pre-binding.
pub fn ingest_papers_batch(
    conn: &mut Connection,
    project_id: &str,
    raw_candidates: Vec<PaperCandidate>,
) -> AppResult<BatchIngestStats> {
    let total_parsed = raw_candidates.len();
    if total_parsed == 0 {
        return Ok(BatchIngestStats::default());
    }

    let batch_deduped = merge_candidates_in_batch(raw_candidates);
    let in_batch_merged = total_parsed.saturating_sub(batch_deduped.len());

    let tx = conn.transaction()?;
    let now = now_ms();

    let (template_id, template_version): (Option<String>, Option<i64>) = tx.query_row(
        "SELECT template_id, template_version FROM projects WHERE id = ?1 AND deleted_at IS NULL",
        params![project_id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;

    let mut existing_rows = load_existing_papers(&tx)?;
    let mut pmid_idx: HashMap<String, usize> = HashMap::new();
    let mut doi_idx: HashMap<String, usize> = HashMap::new();
    let mut title_idx: HashMap<String, usize> = HashMap::new();

    for (i, row) in existing_rows.iter().enumerate() {
        if let Some(p) = &row.canonical_pmid {
            pmid_idx.insert(p.clone(), i);
        }
        if let Some(d) = &row.canonical_doi {
            doi_idx.insert(d.clone(), i);
        }
        if !row.title_norm.is_empty() {
            title_idx.insert(row.title_norm.clone(), i);
        }
    }

    let mut inserted_new = 0usize;
    let mut db_merged = 0usize;
    let mut reused_cache = 0usize;

    for cand in batch_deduped {
        let c_pmid = normalize_pmid(cand.pmid.as_deref());
        let c_doi = normalize_doi(cand.doi.as_deref());
        let c_title = if cand.title.trim().is_empty() {
            c_doi
                .clone()
                .or_else(|| c_pmid.clone().map(|p| format!("PMID:{p}")))
                .unwrap_or_else(|| "Untitled Record".to_string())
        } else {
            cand.title.trim().to_string()
        };
        let c_title_norm = normalize_title(&c_title);
        let c_journal_norm =
            best_journal_norm(cand.journal_full.as_deref(), cand.journal_abbr.as_deref());

        // L1 -> L2 -> L3 lookup
        let mut hit = c_pmid.as_ref().and_then(|p| pmid_idx.get(p).copied());
        if hit.is_none() {
            hit = c_doi.as_ref().and_then(|d| doi_idx.get(d).copied());
        }
        if hit.is_none() && !c_title_norm.is_empty() {
            hit = title_idx.get(&c_title_norm).copied();
        }
        if hit.is_none() && !c_title_norm.is_empty() {
            for (idx, row) in existing_rows.iter().enumerate() {
                let r_journal_norm = best_journal_norm(
                    row.journal_full.as_deref(),
                    row.journal_abbr.as_deref(),
                );
                if is_semantic_duplicate(
                    &row.title_norm,
                    row.publication_year,
                    &row.authors,
                    r_journal_norm.as_deref(),
                    &c_title_norm,
                    cand.publication_year,
                    &cand.authors,
                    c_journal_norm.as_deref(),
                ) {
                    hit = Some(idx);
                    break;
                }
            }
        }

        let paper_id = if let Some(idx) = hit {
            db_merged += 1;
            let row = &mut existing_rows[idx];

            // Avoid violating partial unique indexes if another row already owns incoming PMID/DOI
            let safe_pmid = match (&row.canonical_pmid, &c_pmid) {
                (Some(existing_p), _) => Some(existing_p.clone()),
                (None, Some(new_p)) if !pmid_idx.contains_key(new_p) => Some(new_p.clone()),
                _ => None,
            };
            let safe_doi = match (&row.canonical_doi, &c_doi) {
                (Some(existing_d), _) => Some(existing_d.clone()),
                (None, Some(new_d)) if !doi_idx.contains_key(new_d) => Some(new_d.clone()),
                _ => None,
            };

            if c_title.chars().count() > row.title.chars().count() {
                row.title = c_title;
                row.title_norm = normalize_title(&row.title);
            }
            row.canonical_pmid = safe_pmid.clone();
            row.pmid = pick_better_opt(row.pmid.take(), safe_pmid.or(cand.pmid));
            row.canonical_doi = safe_doi.clone();
            row.doi = pick_better_opt(row.doi.take(), safe_doi.or(cand.doi));
            row.authors = pick_better_authors(&row.authors, &cand.authors);
            row.journal_full = pick_better_opt(row.journal_full.take(), cand.journal_full);
            row.journal_abbr = pick_better_opt(row.journal_abbr.take(), cand.journal_abbr);
            if row.publication_year.is_none() {
                row.publication_year = cand.publication_year;
            }
            row.keywords = merge_keywords(&row.keywords, &cand.keywords);
            row.abstract_text = pick_better_opt(row.abstract_text.take(), cand.abstract_text);
            merge_extra_fields(&mut row.extra_fields, &cand.extra_fields);
            merge_raw_records(&mut row.raw_records, cand.raw_record.as_deref());

            tx.execute(
                r#"
                UPDATE papers
                SET canonical_pmid = ?2,
                    canonical_doi = ?3,
                    title_norm = ?4,
                    title = ?5,
                    authors_json = ?6,
                    journal_full = ?7,
                    journal_abbr = ?8,
                    publication_year = ?9,
                    doi = ?10,
                    pmid = ?11,
                    keywords_json = ?12,
                    abstract_text = ?13,
                    extra_fields_json = ?14,
                    raw_records_json = ?15,
                    updated_at = ?16
                WHERE id = ?1
                "#,
                params![
                    row.id,
                    row.canonical_pmid,
                    row.canonical_doi,
                    row.title_norm,
                    row.title,
                    serde_json::to_string(&row.authors)?,
                    row.journal_full,
                    row.journal_abbr,
                    row.publication_year,
                    row.doi,
                    row.pmid,
                    serde_json::to_string(&row.keywords)?,
                    row.abstract_text,
                    serde_json::to_string(&row.extra_fields)?,
                    serde_json::to_string(&row.raw_records)?,
                    now,
                ],
            )?;

            if let Some(p) = &row.canonical_pmid {
                pmid_idx.insert(p.clone(), idx);
            }
            if let Some(d) = &row.canonical_doi {
                doi_idx.insert(d.clone(), idx);
            }
            if !row.title_norm.is_empty() {
                title_idx.insert(row.title_norm.clone(), idx);
            }
            row.id.clone()
        } else {
            inserted_new += 1;
            let id = new_id();
            let raw_records = cand
                .raw_record
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| vec![s.to_string()])
                .unwrap_or_default();

            let new_row = ExistingPaperRow {
                id: id.clone(),
                canonical_pmid: c_pmid.clone(),
                canonical_doi: c_doi.clone(),
                title_norm: c_title_norm.clone(),
                title: c_title,
                authors: cand.authors,
                journal_full: cand.journal_full,
                journal_abbr: cand.journal_abbr,
                publication_year: cand.publication_year,
                doi: c_doi.clone().or(cand.doi),
                pmid: c_pmid.clone().or(cand.pmid),
                keywords: cand.keywords,
                abstract_text: cand.abstract_text,
                extra_fields: cand.extra_fields,
                raw_records,
            };

            tx.execute(
                r#"
                INSERT INTO papers (
                    id, canonical_pmid, canonical_doi, title_norm, title,
                    authors_json, journal_full, journal_abbr, publication_year,
                    doi, pmid, keywords_json, abstract_text,
                    extra_fields_json, raw_records_json,
                    created_at, updated_at, deleted_at
                )
                VALUES (
                    ?1, ?2, ?3, ?4, ?5,
                    ?6, ?7, ?8, ?9,
                    ?10, ?11, ?12, ?13,
                    ?14, ?15,
                    ?16, ?16, NULL
                )
                "#,
                params![
                    new_row.id,
                    new_row.canonical_pmid,
                    new_row.canonical_doi,
                    new_row.title_norm,
                    new_row.title,
                    serde_json::to_string(&new_row.authors)?,
                    new_row.journal_full,
                    new_row.journal_abbr,
                    new_row.publication_year,
                    new_row.doi,
                    new_row.pmid,
                    serde_json::to_string(&new_row.keywords)?,
                    new_row.abstract_text,
                    serde_json::to_string(&new_row.extra_fields)?,
                    serde_json::to_string(&new_row.raw_records)?,
                    now,
                ],
            )?;

            let idx = existing_rows.len();
            if let Some(p) = &new_row.canonical_pmid {
                pmid_idx.insert(p.clone(), idx);
            }
            if let Some(d) = &new_row.canonical_doi {
                doi_idx.insert(d.clone(), idx);
            }
            if !new_row.title_norm.is_empty() {
                title_idx.insert(new_row.title_norm.clone(), idx);
            }
            existing_rows.push(new_row);
            id
        };

        let cached_analysis_id = find_reusable_analysis_id(
            &tx,
            &paper_id,
            template_id.as_deref(),
            template_version,
        )?;
        let is_reused = cached_analysis_id.is_some();
        if is_reused {
            reused_cache += 1;
        }

        let pp_id = new_id();
        tx.execute(
            r#"
            INSERT INTO project_papers (
                id, project_id, paper_id, source_type, source_file,
                screening_status, screening_note, active_analysis_id, reused_from_cache,
                created_at, updated_at, deleted_at
            )
            VALUES (?1, ?2, ?3, ?4, ?5, 'unreviewed', NULL, ?6, ?7, ?8, ?8, NULL)
            ON CONFLICT(project_id, paper_id) DO UPDATE SET
                deleted_at = NULL,
                source_type = CASE
                    WHEN project_papers.deleted_at IS NOT NULL THEN excluded.source_type
                    ELSE project_papers.source_type
                END,
                source_file = COALESCE(project_papers.source_file, excluded.source_file),
                active_analysis_id = COALESCE(project_papers.active_analysis_id, excluded.active_analysis_id),
                reused_from_cache = CASE
                    WHEN project_papers.active_analysis_id IS NULL AND excluded.active_analysis_id IS NOT NULL THEN 1
                    ELSE project_papers.reused_from_cache
                END,
                updated_at = excluded.updated_at
            "#,
            params![
                pp_id,
                project_id,
                paper_id,
                cand.source_type,
                cand.source_file,
                cached_analysis_id,
                i64::from(is_reused),
                now,
            ],
        )?;
    }

    tx.execute(
        "UPDATE projects SET updated_at = ?2 WHERE id = ?1",
        params![project_id, now],
    )?;

    tx.commit()?;

    Ok(BatchIngestStats {
        total_parsed,
        inserted_new,
        deduplicated_merged: in_batch_merged + db_merged,
        reused_cache,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{repo, Database};

    fn make_candidate(title: &str) -> PaperCandidate {
        PaperCandidate {
            pmid: None,
            doi: None,
            title: title.to_string(),
            authors: vec![],
            journal_full: None,
            journal_abbr: None,
            publication_year: None,
            keywords: vec![],
            abstract_text: None,
            extra_fields: Map::new(),
            raw_record: None,
            source_type: "wos".to_string(),
            source_file: Some("sample.xlsx".to_string()),
        }
    }

    #[test]
    fn normalizes_doi_pmid_and_titles() {
        assert_eq!(
            normalize_doi(Some("https://doi.org/10.1038/S41586-024-00001-X [doi].")),
            Some("10.1038/s41586-024-00001-x".into())
        );
        assert_eq!(normalize_doi(Some("DOI: 10.1000/abc")), Some("10.1000/abc".into()));
        assert_eq!(normalize_pmid(Some("PMID: 38912345")), Some("38912345".into()));
        assert_eq!(
            normalize_title("Gut-Microbiota & AI: A 2025 Review!"),
            "gut microbiota ai a 2025 review"
        );
    }

    #[test]
    fn three_tier_dedup_merges_fields_and_reuses_cross_project_analysis_cache() {
        let db = Database::open_in_memory().unwrap();
        let mut conn = rusqlite::Connection::open_in_memory().unwrap();
        // Reuse Database helper via open_in_memory directly
        let _ = db;
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        crate::db::migrations::run_migrations(&mut conn).unwrap();
        crate::db::seeds::seed_builtin_templates(&mut conn).unwrap();

        let templates = repo::list_templates(&conn).unwrap();
        let tpl = &templates[0];
        let now = now_ms();
        let proj1 = new_id();
        let proj2 = new_id();

        for (pid, name) in [(&proj1, "Project A"), (&proj2, "Project B")] {
            conn.execute(
                "INSERT INTO projects (id, name, source_mode, template_id, template_version, created_at, updated_at)
                 VALUES (?1, ?2, 'local_import', ?3, ?4, ?5, ?5)",
                params![pid, name, tpl.id, tpl.version, now],
            )
            .unwrap();
        }

        // First import into Project A: partial metadata (missing abstract, abbreviated journal)
        let mut p1 = make_candidate("Deep Learning for Single-Cell RNA Sequencing Analysis");
        p1.doi = Some("https://doi.org/10.1038/s41592-024-001".into());
        p1.authors = vec!["Alice Zhang".into()];
        p1.journal_abbr = Some("Nat Methods".into());
        p1.publication_year = Some(2024);

        // L3 semantic fuzzy duplicate in the SAME batch (title Jaccard 8/9 = 0.888 >= 0.85 + same year + author overlap)
        let mut p1_fuzzy = make_candidate("Deep Learning for Single Cell RNA Sequencing Analysis Benchmark");
        p1_fuzzy.authors = vec!["Alice Zhang".into(), "Bob Li".into()];
        p1_fuzzy.journal_full = Some("Nature Methods".into());
        p1_fuzzy.publication_year = Some(2024);
        p1_fuzzy.abstract_text = Some("A comprehensive benchmark of single-cell foundation models.".into());
        p1_fuzzy.keywords = vec!["scRNA-seq".into(), "deep learning".into()];

        let stats1 = ingest_papers_batch(&mut conn, &proj1, vec![p1, p1_fuzzy]).unwrap();
        assert_eq!(stats1.total_parsed, 2);
        assert_eq!(stats1.inserted_new, 1);
        assert_eq!(stats1.deduplicated_merged, 1);
        assert_eq!(stats1.reused_cache, 0);

        // Verify merged fields in global papers table
        let (paper_id, journal_full, abstract_text, authors_json): (
            String,
            Option<String>,
            Option<String>,
            String,
        ) = conn
            .query_row(
                "SELECT id, journal_full, abstract_text, authors_json FROM papers LIMIT 1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .unwrap();
        assert_eq!(journal_full.as_deref(), Some("Nature Methods"));
        assert!(abstract_text.unwrap().contains("comprehensive benchmark"));
        assert!(authors_json.contains("Bob Li"));

        // Insert a succeeded analysis result for (paper_id, tpl.id, tpl.version)
        let analysis_id = new_id();
        conn.execute(
            "INSERT INTO analysis_results (
                id, paper_id, project_id, template_id, template_version, model_id,
                status, attempts, structured_json, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, 'Qwen/Qwen2.5-7B-Instruct', 'succeeded', 1, '{}', ?6, ?6)",
            params![analysis_id, paper_id, proj1, tpl.id, tpl.version, now],
        )
        .unwrap();

        // Now import same paper (by DOI) into Project B -> must deduplicate AND bind cached analysis!
        let mut p2 = make_candidate("Deep Learning for Single-Cell RNA Sequencing Analysis");
        p2.doi = Some("10.1038/s41592-024-001".into());
        p2.pmid = Some("39991111".into());

        let stats2 = ingest_papers_batch(&mut conn, &proj2, vec![p2]).unwrap();
        assert_eq!(stats2.inserted_new, 0);
        assert_eq!(stats2.deduplicated_merged, 1);
        assert_eq!(stats2.reused_cache, 1);

        let (bound_analysis, reused_flag): (Option<String>, i64) = conn
            .query_row(
                "SELECT active_analysis_id, reused_from_cache FROM project_papers WHERE project_id = ?1 AND paper_id = ?2",
                params![proj2, paper_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(bound_analysis.as_deref(), Some(analysis_id.as_str()));
        assert_eq!(reused_flag, 1);
    }
}
