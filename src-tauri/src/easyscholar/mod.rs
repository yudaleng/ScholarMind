use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::{Duration, Instant};

use async_trait::async_trait;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;
use tokio::sync::Mutex;
use tokio_util::sync::CancellationToken;

use crate::db::{now_ms, Database};
use crate::error::{AppError, AppResult};
use crate::llm::client::safe_snippet;
use crate::models::{JournalMetricsDto, JournalMetricsRefreshResult, MetricDefinition};

pub const EASYSCHOLAR_RANK_URL: &str = "https://www.easyscholar.cc/open/getPublicationRank";
pub const CACHE_TTL_MS: i64 = 365 * 24 * 60 * 60 * 1000;
const REQUEST_INTERVAL_MS: u64 = 500;

/// Authoritative catalog of all 41 EasyScholar journal metrics across 4 categories,
/// fixing the legacy bug where 19 university rankings (including `xdu`) were dropped.
pub fn metric_catalog() -> Vec<MetricDefinition> {
    let entries: &[(&str, &str, &str, &str, bool)] = &[
        // 国际标准 (13)
        ("sciif", "SCI 影响因子 (IF)", "international", "国际标准", true),
        ("sci", "JCR 分区", "international", "国际标准", true),
        ("sciif5", "5 年影响因子", "international", "国际标准", false),
        ("jci", "JCI 期刊引文指标", "international", "国际标准", false),
        ("ssci", "SSCI 分区", "international", "国际标准", false),
        ("ahci", "A&HCI 收录", "international", "国际标准", false),
        ("esi", "ESI 学科", "international", "国际标准", true),
        ("ccf", "CCF 推荐等级", "international", "国际标准", true),
        ("eii", "EI 检索", "international", "国际标准", false),
        ("fms", "FMS 管理科学推荐", "international", "国际标准", false),
        ("utd24", "UTD 24 商科顶级", "international", "国际标准", false),
        ("ajg", "AJG / ABS 星级", "international", "国际标准", false),
        ("ft50", "FT 50 商科顶级", "international", "国际标准", false),
        // 中国标准 (7)
        ("sciBase", "中科院基础版分区", "china", "中国标准", false),
        ("sciUp", "中科院升级版大类", "china", "中国标准", true),
        ("sciUpSmall", "中科院升级版小类", "china", "中国标准", false),
        ("sciUpTop", "中科院 Top 期刊", "china", "中国标准", false),
        ("sciWarn", "中科院预警期刊", "china", "中国标准", false),
        ("cscd", "CSCD 核心库", "china", "中国标准", false),
        ("zhongguokejihexin", "中国科技核心", "china", "中国标准", false),
        // 国内核心 (2)
        ("pku", "北大核心", "domestic_core", "国内核心", true),
        ("cssci", "南大核心 (CSSCI)", "domestic_core", "国内核心", false),
        // 19 所高校认定 (19)
        ("swufe", "西南财经大学", "university", "19 所高校认定", false),
        ("cufe", "中央财经大学", "university", "19 所高校认定", false),
        ("uibe", "对外经济贸易大学", "university", "19 所高校认定", false),
        ("sdufe", "山东财经大学", "university", "19 所高校认定", false),
        ("xdu", "西安电子科技大学", "university", "19 所高校认定", false),
        ("swjtu", "西南交通大学", "university", "19 所高校认定", false),
        ("ruc", "中国人民大学", "university", "19 所高校认定", false),
        ("xmu", "厦门大学", "university", "19 所高校认定", false),
        ("sjtu", "上海交通大学", "university", "19 所高校认定", false),
        ("fdu", "复旦大学", "university", "19 所高校认定", false),
        ("hhu", "河海大学", "university", "19 所高校认定", false),
        ("cqu", "重庆大学", "university", "19 所高校认定", false),
        ("nju", "南京大学", "university", "19 所高校认定", false),
        ("xju", "新疆大学", "university", "19 所高校认定", false),
        ("cug", "中国地质大学", "university", "19 所高校认定", false),
        ("cju", "长江大学", "university", "19 所高校认定", false),
        ("zju", "浙江大学", "university", "19 所高校认定", false),
        ("scu", "四川大学", "university", "19 所高校认定", false),
        ("cpu", "中国药科大学", "university", "19 所高校认定", false),
    ];

    entries
        .iter()
        .map(|(key, label, category, cat_label, rec)| MetricDefinition {
            key: (*key).to_string(),
            label: (*label).to_string(),
            category: (*category).to_string(),
            category_label: (*cat_label).to_string(),
            recommended: *rec,
        })
        .collect()
}

pub fn recommended_metric_keys() -> Vec<String> {
    metric_catalog()
        .into_iter()
        .filter(|m| m.recommended)
        .map(|m| m.key)
        .collect()
}

fn canonical_metric_key(raw_key: &str) -> Option<&'static str> {
    match raw_key.trim().to_ascii_lowercase().as_str() {
        "sciif" => Some("sciif"),
        "sci" => Some("sci"),
        "sciif5" => Some("sciif5"),
        "jci" => Some("jci"),
        "ssci" => Some("ssci"),
        "ahci" => Some("ahci"),
        "esi" => Some("esi"),
        "ccf" => Some("ccf"),
        "eii" => Some("eii"),
        "fms" => Some("fms"),
        "utd24" => Some("utd24"),
        "ajg" => Some("ajg"),
        "ft50" => Some("ft50"),
        "scibase" => Some("sciBase"),
        "sciup" => Some("sciUp"),
        "sciupsmall" => Some("sciUpSmall"),
        "sciuptop" => Some("sciUpTop"),
        "sciwarn" => Some("sciWarn"),
        "cscd" => Some("cscd"),
        "zhongguokejihexin" => Some("zhongguokejihexin"),
        "pku" => Some("pku"),
        "cssci" => Some("cssci"),
        "swufe" | "西南财经大学" => Some("swufe"),
        "cufe" | "中央财经大学" => Some("cufe"),
        "uibe" | "对外经济贸易大学" => Some("uibe"),
        "sdufe" | "山东财经大学" => Some("sdufe"),
        "xdu" | "西安电子科技大学" => Some("xdu"),
        "swjtu" | "西南交通大学" => Some("swjtu"),
        "ruc" | "中国人民大学" => Some("ruc"),
        "xmu" | "厦门大学" => Some("xmu"),
        "sjtu" | "上海交通大学" => Some("sjtu"),
        "fdu" | "复旦大学" => Some("fdu"),
        "hhu" | "河海大学" => Some("hhu"),
        "cqu" | "重庆大学" => Some("cqu"),
        "nju" | "南京大学" => Some("nju"),
        "xju" | "新疆大学" => Some("xju"),
        "cug" | "中国地质大学" => Some("cug"),
        "cju" | "长江大学" => Some("cju"),
        "zju" | "浙江大学" => Some("zju"),
        "scu" | "四川大学" => Some("scu"),
        "cpu" | "中国药科大学" => Some("cpu"),
        _ => None,
    }
}

pub fn normalize_journal_name(name: &str) -> String {
    name.trim()
        .to_ascii_lowercase()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// Strips trailing parenthetical locality/edition qualifiers common in PubMed `<Title>`,
/// e.g. `"Lancet (London, England)" -> "Lancet"`, `"BMJ (Clinical research ed.)" -> "BMJ"`.
pub fn strip_trailing_parenthetical(raw: &str) -> Option<String> {
    let mut current = raw.trim();
    let mut stripped_any = false;
    while current.ends_with(')') {
        let Some(open_idx) = current.rfind('(') else {
            break;
        };
        let prefix = current[..open_idx].trim().trim_end_matches([':', ',', ';']).trim();
        if prefix.is_empty() {
            break;
        }
        current = prefix;
        stripped_any = true;
    }
    if stripped_any && !current.is_empty() {
        Some(current.to_string())
    } else {
        None
    }
}

/// M4: Generates ordered, deduplicated journal lookup candidates for EasyScholar:
/// 1) `journal_full`
/// 2) `journal_full` with trailing parenthetical region/edition suffix stripped
/// 3) `journal_abbr` (and its stripped parenthetical form if applicable)
pub fn build_journal_lookup_candidates(
    journal_full: Option<&str>,
    journal_abbr: Option<&str>,
) -> Vec<String> {
    let mut seen_norm = HashSet::new();
    let mut out = Vec::new();
    let mut push_candidate = |raw: &str| {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return;
        }
        let norm = normalize_journal_name(trimmed);
        if !norm.is_empty() && seen_norm.insert(norm) {
            out.push(trimmed.to_string());
        }
    };

    if let Some(full) = journal_full.map(str::trim).filter(|s| !s.is_empty()) {
        push_candidate(full);
        if let Some(stripped) = strip_trailing_parenthetical(full) {
            push_candidate(&stripped);
        }
    }
    if let Some(abbr) = journal_abbr.map(str::trim).filter(|s| !s.is_empty()) {
        push_candidate(abbr);
        if let Some(stripped) = strip_trailing_parenthetical(abbr) {
            push_candidate(&stripped);
        }
    }
    out
}

#[derive(Debug, Clone)]
pub struct JournalMetricsProgressUpdate {
    pub total_unique_journals: usize,
    pub processed: usize,
    pub cache_hits: usize,
    pub fetched_from_api: usize,
    pub failed_or_missing: usize,
    pub current_journal: String,
}

#[derive(Clone, Default)]
pub struct EasyScholarRateLimiter {
    last_request: Arc<Mutex<Option<Instant>>>,
    min_interval_ms: u64,
}

impl EasyScholarRateLimiter {
    pub fn new() -> Self {
        Self {
            last_request: Arc::new(Mutex::new(None)),
            min_interval_ms: REQUEST_INTERVAL_MS,
        }
    }

    #[cfg(test)]
    pub fn with_interval_ms(min_interval_ms: u64) -> Self {
        Self {
            last_request: Arc::new(Mutex::new(None)),
            min_interval_ms,
        }
    }

    pub async fn wait_turn(&self) {
        if self.min_interval_ms == 0 {
            return;
        }
        let min_gap = Duration::from_millis(self.min_interval_ms);
        let mut guard = self.last_request.lock().await;
        if let Some(prev) = *guard {
            let elapsed = prev.elapsed();
            if elapsed < min_gap {
                tokio::time::sleep(min_gap - elapsed).await;
            }
        }
        *guard = Some(Instant::now());
    }
}

#[async_trait]
pub trait EasyScholarClient: Send + Sync {
    async fn fetch_publication_rank(
        &self,
        journal_name: &str,
        secret_key: &str,
    ) -> AppResult<Value>;
}

#[derive(Clone)]
pub struct ReqwestEasyScholarClient {
    http_client: reqwest::Client,
}

impl ReqwestEasyScholarClient {
    pub fn new(http_client: reqwest::Client) -> Self {
        Self { http_client }
    }
}

pub fn format_sanitized_reqwest_error(prefix: &str, err: reqwest::Error, secret_key: &str) -> String {
    let cleaned = err.without_url().to_string();
    format!("{prefix}：{}", safe_snippet(&cleaned, secret_key))
}

#[async_trait]
impl EasyScholarClient for ReqwestEasyScholarClient {
    async fn fetch_publication_rank(
        &self,
        journal_name: &str,
        secret_key: &str,
    ) -> AppResult<Value> {
        let resp = self
            .http_client
            .get(EASYSCHOLAR_RANK_URL)
            .query(&[
                ("secretKey", secret_key.trim()),
                ("publicationName", journal_name.trim()),
            ])
            .header("Accept", "application/json")
            .timeout(Duration::from_secs(20))
            .send()
            .await
            .map_err(|err| {
                AppError::Network(format_sanitized_reqwest_error(
                    "EasyScholar 请求失败",
                    err,
                    secret_key,
                ))
            })?;

        let status = resp.status();
        let body = resp
            .text()
            .await
            .map_err(|_| AppError::Network("读取 EasyScholar 响应体失败".into()))?;
        if !status.is_success() {
            return Err(AppError::Upstream(format!(
                "EasyScholar 返回 HTTP {}：{}",
                status.as_u16(),
                safe_snippet(&body, secret_key)
            )));
        }
        serde_json::from_str(&body)
            .map_err(|_| AppError::Upstream("EasyScholar 响应不是合法 JSON".into()))
    }
}

#[derive(Debug, Clone)]
pub struct ParsedEasyScholarRecord {
    pub journal_norm: String,
    pub journal_raw: String,
    pub issn: Option<String>,
    pub eissn: Option<String>,
    pub publisher: Option<String>,
    pub subject_area: Option<String>,
    pub official_rank_json: Option<String>,
    pub custom_rank_json: Option<String>,
    pub metrics: HashMap<String, String>,
}

fn value_as_clean_string(val: &Value) -> Option<String> {
    match val {
        Value::Null => None,
        Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        }
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(b) => Some(b.to_string()),
        _ => None,
    }
}

pub fn parse_easyscholar_response(
    journal_raw: &str,
    root: &Value,
) -> AppResult<ParsedEasyScholarRecord> {
    let code = root.get("code").and_then(Value::as_i64).unwrap_or(-1);
    if code != 200 {
        let msg = root
            .get("msg")
            .and_then(Value::as_str)
            .or_else(|| root.get("message").and_then(Value::as_str))
            .unwrap_or("EasyScholar 查询失败");
        return Err(AppError::Upstream(msg.to_string()));
    }

    let data = root
        .get("data")
        .filter(|v| !v.is_null())
        .ok_or_else(|| AppError::NotFound(format!("未查询到期刊「{journal_raw}」指标")))?;

    let mut issn: Option<String> = None;
    let mut eissn: Option<String> = None;
    let mut publisher: Option<String> = None;
    let mut subject_area: Option<String> = None;
    let mut metrics: HashMap<String, String> = HashMap::new();

    let official_rank = data.get("officialRank").filter(|v| !v.is_null());
    let official_rank_json = official_rank.and_then(|v| serde_json::to_string(v).ok());

    if let Some(official) = official_rank {
        let rank_obj = official
            .get("all")
            .filter(|v| v.is_object())
            .or_else(|| official.get("select").filter(|v| v.is_object()));

        if let Some(obj) = rank_obj.and_then(Value::as_object) {
            for (k, v) in obj {
                let Some(val_str) = value_as_clean_string(v) else {
                    continue;
                };
                match k.trim().to_ascii_lowercase().as_str() {
                    "issn" => issn = Some(val_str),
                    "eissn" => eissn = Some(val_str),
                    "publisher" => publisher = Some(val_str),
                    "subjectarea" => subject_area = Some(val_str),
                    _ => {
                        if let Some(canon) = canonical_metric_key(k) {
                            metrics.insert(canon.to_string(), val_str);
                        }
                    }
                }
            }
        }
    }

    let custom_rank = data.get("customRank").filter(|v| !v.is_null());
    let custom_rank_json = custom_rank.and_then(|v| serde_json::to_string(v).ok());

    if let Some(custom) = custom_rank {
        parse_custom_rank_into(custom, &mut metrics);
    }

    // Also include 4 metadata fields in metrics map under reserved keys? Keep them cleanly in DTO fields
    // while storing all 41 metrics + metadata cleanly in `metrics_json`.
    let mut stored_metrics = metrics;
    if let Some(ref v) = eissn {
        stored_metrics.insert("_meta_eissn".into(), v.clone());
    }
    if let Some(ref v) = publisher {
        stored_metrics.insert("_meta_publisher".into(), v.clone());
    }
    if let Some(ref v) = subject_area {
        stored_metrics.insert("_meta_subjectArea".into(), v.clone());
    }

    Ok(ParsedEasyScholarRecord {
        journal_norm: normalize_journal_name(journal_raw),
        journal_raw: journal_raw.trim().to_string(),
        issn,
        eissn,
        publisher,
        subject_area,
        official_rank_json,
        custom_rank_json,
        metrics: stored_metrics,
    })
}

fn parse_custom_rank_into(custom_rank: &Value, metrics: &mut HashMap<String, String>) {
    let Some(rank_info_arr) = custom_rank.get("rankInfo").and_then(Value::as_array) else {
        return;
    };
    let Some(rank_arr) = custom_rank.get("rank").and_then(Value::as_array) else {
        return;
    };

    let mut info_by_uuid: HashMap<&str, &Value> = HashMap::new();
    for info in rank_info_arr {
        if let Some(uuid) = info.get("uuid").and_then(Value::as_str) {
            info_by_uuid.insert(uuid, info);
        }
    }

    for entry in rank_arr {
        let Some(raw) = entry.as_str() else {
            continue;
        };
        let Some((uuid, rank_num)) = raw.split_once("&&&") else {
            continue;
        };
        let Some(info) = info_by_uuid.get(uuid.trim()) else {
            continue;
        };
        let rank_field = match rank_num.trim() {
            "1" => "oneRankText",
            "2" => "twoRankText",
            "3" => "threeRankText",
            "4" => "fourRankText",
            "5" => "fiveRankText",
            _ => continue,
        };
        let rank_text = info
            .get(rank_field)
            .and_then(value_as_clean_string)
            .unwrap_or_default();
        if rank_text.is_empty() {
            continue;
        }
        let abb = info
            .get("abbName")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        let full = info
            .get("fullName")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        if let Some(canon) = canonical_metric_key(abb).or_else(|| canonical_metric_key(full)) {
            metrics.insert(canon.to_string(), rank_text);
        }
    }
}

pub fn load_cached_journal_metrics(
    conn: &Connection,
    journal_norm: &str,
) -> AppResult<Option<JournalMetricsDto>> {
    let now = now_ms();
    conn.query_row(
        r#"
        SELECT journal_norm, journal_raw, issn, metrics_json, fetched_at, expires_at
        FROM journal_metrics_cache
        WHERE journal_norm = ?1
        "#,
        params![journal_norm],
        |row| {
            let metrics_json: String = row.get(3)?;
            let mut map: HashMap<String, String> =
                serde_json::from_str(&metrics_json).unwrap_or_default();
            let eissn = map.remove("_meta_eissn");
            let publisher = map.remove("_meta_publisher");
            let subject_area = map.remove("_meta_subjectArea");
            let expires_at: i64 = row.get(5)?;
            Ok(JournalMetricsDto {
                journal_norm: row.get(0)?,
                journal_raw: row.get(1)?,
                issn: row.get(2)?,
                eissn,
                publisher,
                subject_area,
                metrics: map,
                fetched_at: row.get(4)?,
                expires_at,
                is_expired: expires_at <= now,
            })
        },
    )
    .optional()
    .map_err(Into::into)
}

pub fn save_cached_journal_metrics(
    conn: &Connection,
    record: &ParsedEasyScholarRecord,
) -> AppResult<JournalMetricsDto> {
    let now = now_ms();
    let expires_at = now + CACHE_TTL_MS;
    let metrics_json = serde_json::to_string(&record.metrics)?;

    conn.execute(
        r#"
        INSERT INTO journal_metrics_cache (
            journal_norm, journal_raw, issn,
            official_rank_json, custom_rank_json, metrics_json,
            fetched_at, expires_at, updated_at
        )
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?7)
        ON CONFLICT(journal_norm) DO UPDATE SET
            journal_raw = excluded.journal_raw,
            issn = COALESCE(excluded.issn, journal_metrics_cache.issn),
            official_rank_json = excluded.official_rank_json,
            custom_rank_json = excluded.custom_rank_json,
            metrics_json = excluded.metrics_json,
            fetched_at = excluded.fetched_at,
            expires_at = excluded.expires_at,
            updated_at = excluded.updated_at
        "#,
        params![
            record.journal_norm,
            record.journal_raw,
            record.issn,
            record.official_rank_json,
            record.custom_rank_json,
            metrics_json,
            now,
            expires_at,
        ],
    )?;

    let mut clean_metrics = record.metrics.clone();
    clean_metrics.remove("_meta_eissn");
    clean_metrics.remove("_meta_publisher");
    clean_metrics.remove("_meta_subjectArea");

    Ok(JournalMetricsDto {
        journal_norm: record.journal_norm.clone(),
        journal_raw: record.journal_raw.clone(),
        issn: record.issn.clone(),
        eissn: record.eissn.clone(),
        publisher: record.publisher.clone(),
        subject_area: record.subject_area.clone(),
        metrics: clean_metrics,
        fetched_at: now,
        expires_at,
        is_expired: false,
    })
}

/// Returns paper_id -> JournalMetricsDto for all papers in a project that have cached metrics.
/// M4: Uses multi-tier candidate chain (`journal_full` -> stripped parenthetical -> `journal_abbr`)
/// to maximize cache hits across PubMed, WoS, Scopus, and RIS sources.
pub fn get_project_journal_metrics_map(
    conn: &Connection,
    project_id: &str,
) -> AppResult<HashMap<String, JournalMetricsDto>> {
    let mut stmt = conn.prepare(
        r#"
        SELECT pa.id, pa.journal_full, pa.journal_abbr
        FROM project_papers pp
        INNER JOIN papers pa ON pa.id = pp.paper_id AND pa.deleted_at IS NULL
        WHERE pp.project_id = ?1 AND pp.deleted_at IS NULL
        "#,
    )?;

    let papers: Vec<(String, Option<String>, Option<String>)> = stmt
        .query_map(params![project_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
        .collect::<Result<Vec<_>, _>>()?;
    drop(stmt);

    let mut cache_by_norm: HashMap<String, Option<JournalMetricsDto>> = HashMap::new();
    let mut lookup = |norm: &str| -> AppResult<Option<JournalMetricsDto>> {
        if norm.is_empty() {
            return Ok(None);
        }
        if !cache_by_norm.contains_key(norm) {
            let loaded = load_cached_journal_metrics(conn, norm)?;
            cache_by_norm.insert(norm.to_string(), loaded);
        }
        Ok(cache_by_norm.get(norm).and_then(|v| v.clone()))
    };

    let mut out = HashMap::new();

    for (paper_id, j_full, j_abbr) in papers {
        let candidates = build_journal_lookup_candidates(j_full.as_deref(), j_abbr.as_deref());
        for cand in candidates {
            let norm = normalize_journal_name(&cand);
            if let Some(dto) = lookup(&norm)? {
                out.insert(paper_id, dto);
                break;
            }
        }
    }

    Ok(out)
}

#[derive(Debug, Clone)]
pub struct UniqueJournalLookupGroup {
    pub primary_norm: String,
    pub primary_raw: String,
    pub candidates: Vec<String>,
}

pub fn collect_project_unique_journal_groups(
    conn: &Connection,
    project_id: &str,
) -> AppResult<Vec<UniqueJournalLookupGroup>> {
    let mut stmt = conn.prepare(
        r#"
        SELECT pa.journal_full, pa.journal_abbr
        FROM project_papers pp
        INNER JOIN papers pa ON pa.id = pp.paper_id AND pa.deleted_at IS NULL
        WHERE pp.project_id = ?1 AND pp.deleted_at IS NULL
        "#,
    )?;

    let rows: Vec<(Option<String>, Option<String>)> = stmt
        .query_map(params![project_id], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<Result<Vec<_>, _>>()?;
    drop(stmt);

    let mut by_primary: HashMap<String, usize> = HashMap::new();
    let mut groups: Vec<UniqueJournalLookupGroup> = Vec::new();
    for (j_full, j_abbr) in rows {
        let candidates = build_journal_lookup_candidates(j_full.as_deref(), j_abbr.as_deref());
        let Some(primary_raw) = candidates.first().cloned() else {
            continue;
        };
        let primary_norm = normalize_journal_name(&primary_raw);
        if let Some(&idx) = by_primary.get(&primary_norm) {
            let group = &mut groups[idx];
            let mut existing_norms: HashSet<String> = group
                .candidates
                .iter()
                .map(|c| normalize_journal_name(c))
                .collect();
            for cand in candidates {
                let n = normalize_journal_name(&cand);
                if existing_norms.insert(n) {
                    group.candidates.push(cand);
                }
            }
        } else {
            by_primary.insert(primary_norm.clone(), groups.len());
            groups.push(UniqueJournalLookupGroup {
                primary_norm,
                primary_raw,
                candidates,
            });
        }
    }

    Ok(groups)
}

pub fn collect_project_unique_journals(
    conn: &Connection,
    project_id: &str,
) -> AppResult<Vec<(String, String)>> {
    Ok(collect_project_unique_journal_groups(conn, project_id)?
        .into_iter()
        .map(|g| (g.primary_norm, g.primary_raw))
        .collect())
}

pub fn count_uncached_project_journals(conn: &Connection, project_id: &str) -> AppResult<usize> {
    let groups = collect_project_unique_journal_groups(conn, project_id)?;
    let mut uncached = 0usize;
    for group in groups {
        let mut hit = false;
        for cand in &group.candidates {
            let norm = normalize_journal_name(cand);
            if load_cached_journal_metrics(conn, &norm)?.is_some_and(|c| !c.is_expired) {
                hit = true;
                break;
            }
        }
        if !hit {
            uncached += 1;
        }
    }
    Ok(uncached)
}

/// Fetches and caches journal metrics for all unique journals in a project.
/// Gracefully skips or falls back to stale cache on missing key / upstream error.
/// Responds immediately to `cancel` between items, during throttling, and during in-flight HTTP calls.
pub async fn refresh_project_journal_metrics(
    db: &Database,
    client: &dyn EasyScholarClient,
    limiter: &EasyScholarRateLimiter,
    project_id: &str,
    api_key: Option<&str>,
    force_refresh: bool,
    cancel: Option<&CancellationToken>,
) -> AppResult<JournalMetricsRefreshResult> {
    refresh_project_journal_metrics_with_progress(
        db,
        client,
        limiter,
        project_id,
        api_key,
        force_refresh,
        cancel,
        None,
    )
    .await
}

/// M2 + M4: Multi-tier journal lookup with per-journal progress callback.
#[allow(clippy::too_many_arguments)]
pub async fn refresh_project_journal_metrics_with_progress(
    db: &Database,
    client: &dyn EasyScholarClient,
    limiter: &EasyScholarRateLimiter,
    project_id: &str,
    api_key: Option<&str>,
    force_refresh: bool,
    cancel: Option<&CancellationToken>,
    on_progress: Option<&(dyn Fn(JournalMetricsProgressUpdate) + Send + Sync)>,
) -> AppResult<JournalMetricsRefreshResult> {
    let pid = project_id.to_string();
    let unique_groups = db
        .run(move |conn| collect_project_unique_journal_groups(conn, &pid))
        .await?;

    let total_unique_journals = unique_groups.len();
    let key_opt = api_key.map(str::trim).filter(|k| !k.is_empty());

    if key_opt.is_none() {
        let mut cache_hits = 0usize;
        for (idx, group) in unique_groups.iter().enumerate() {
            let cands = group.candidates.clone();
            let hit = db
                .run(move |conn| {
                    for cand in cands {
                        let n = normalize_journal_name(&cand);
                        if load_cached_journal_metrics(conn, &n)?.is_some() {
                            return Ok(true);
                        }
                    }
                    Ok(false)
                })
                .await?;
            if hit {
                cache_hits += 1;
            }
            if let Some(cb) = on_progress {
                cb(JournalMetricsProgressUpdate {
                    total_unique_journals,
                    processed: idx + 1,
                    cache_hits,
                    fetched_from_api: 0,
                    failed_or_missing: (idx + 1).saturating_sub(cache_hits),
                    current_journal: group.primary_raw.clone(),
                });
            }
        }
        return Ok(JournalMetricsRefreshResult {
            project_id: project_id.to_string(),
            total_unique_journals,
            cache_hits,
            fetched_from_api: 0,
            failed_or_missing: total_unique_journals.saturating_sub(cache_hits),
            skipped_no_key: true,
        });
    }

    let secret_key = key_opt.unwrap();
    let mut cache_hits = 0usize;
    let mut fetched_from_api = 0usize;
    let mut failed_or_missing = 0usize;
    let mut processed = 0usize;

    for group in unique_groups {
        if cancel.is_some_and(CancellationToken::is_cancelled) {
            break;
        }
        let cands_for_cache = group.candidates.clone();
        let cached: Option<JournalMetricsDto> = db
            .run(move |conn| {
                for cand in cands_for_cache {
                    let n = normalize_journal_name(&cand);
                    if let Some(found) = load_cached_journal_metrics(conn, &n)? {
                        return Ok(Some(found));
                    }
                }
                Ok(None)
            })
            .await?;

        if let Some(existing) = &cached {
            if !force_refresh && !existing.is_expired {
                cache_hits += 1;
                processed += 1;
                if let Some(cb) = on_progress {
                    cb(JournalMetricsProgressUpdate {
                        total_unique_journals,
                        processed,
                        cache_hits,
                        fetched_from_api,
                        failed_or_missing,
                        current_journal: group.primary_raw.clone(),
                    });
                }
                continue;
            }
        }

        // M4: Try each candidate in fallback order (`journal_full` -> stripped parenthetical -> `journal_abbr`)
        let mut matched_record: Option<ParsedEasyScholarRecord> = None;
        let mut cancelled_mid_group = false;

        for candidate in &group.candidates {
            if cancel.is_some_and(CancellationToken::is_cancelled) {
                cancelled_mid_group = true;
                break;
            }
            if let Some(tok) = cancel {
                tokio::select! {
                    _ = tok.cancelled() => {
                        cancelled_mid_group = true;
                        break;
                    }
                    _ = limiter.wait_turn() => {}
                }
            } else {
                limiter.wait_turn().await;
            }

            let fetch_res = if let Some(tok) = cancel {
                tokio::select! {
                    _ = tok.cancelled() => {
                        cancelled_mid_group = true;
                        break;
                    }
                    res = client.fetch_publication_rank(candidate, secret_key) => res,
                }
            } else {
                client.fetch_publication_rank(candidate, secret_key).await
            };

            match fetch_res {
                Ok(root) => match parse_easyscholar_response(candidate, &root) {
                    Ok(parsed) => {
                        matched_record = Some(parsed);
                        break;
                    }
                    Err(err) => {
                        log::warn!("EasyScholar 候选名未命中/解析失败 ({}): {}", candidate, err);
                    }
                },
                Err(err) => {
                    log::warn!("EasyScholar 请求失败 ({}): {}", candidate, err);
                }
            }
        }

        if cancelled_mid_group {
            break;
        }

        if let Some(parsed) = matched_record {
            let primary_norm = group.primary_norm.clone();
            let primary_raw = group.primary_raw.clone();
            db.run(move |conn| {
                // Save under matched candidate key AND alias under primary key for O(1) cache hits
                save_cached_journal_metrics(conn, &parsed)?;
                if parsed.journal_norm != primary_norm {
                    let mut alias = parsed.clone();
                    alias.journal_norm = primary_norm;
                    alias.journal_raw = primary_raw;
                    save_cached_journal_metrics(conn, &alias)?;
                }
                Ok(())
            })
            .await?;
            fetched_from_api += 1;
        } else if cached.is_some() {
            cache_hits += 1;
        } else {
            failed_or_missing += 1;
        }

        processed += 1;
        if let Some(cb) = on_progress {
            cb(JournalMetricsProgressUpdate {
                total_unique_journals,
                processed,
                cache_hits,
                fetched_from_api,
                failed_or_missing,
                current_journal: group.primary_raw.clone(),
            });
        }
    }

    Ok(JournalMetricsRefreshResult {
        project_id: project_id.to_string(),
        total_unique_journals,
        cache_hits,
        fetched_from_api,
        failed_or_missing,
        skipped_no_key: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::atomic::{AtomicUsize, Ordering};

    struct MockEasyScholarClient {
        calls: AtomicUsize,
        payload: Option<Value>,
    }

    #[async_trait]
    impl EasyScholarClient for MockEasyScholarClient {
        async fn fetch_publication_rank(
            &self,
            _journal_name: &str,
            _secret_key: &str,
        ) -> AppResult<Value> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            match &self.payload {
                Some(v) => Ok(v.clone()),
                None => Err(AppError::Network("simulated network outage".into())),
            }
        }
    }

    #[test]
    fn catalog_contains_exact_41_metrics_including_19_universities_and_xdu() {
        let catalog = metric_catalog();
        assert_eq!(catalog.len(), 41);
        assert_eq!(
            catalog.iter().filter(|m| m.category == "international").count(),
            13
        );
        assert_eq!(catalog.iter().filter(|m| m.category == "china").count(), 7);
        assert_eq!(
            catalog.iter().filter(|m| m.category == "domestic_core").count(),
            2
        );
        assert_eq!(
            catalog.iter().filter(|m| m.category == "university").count(),
            19
        );
        assert!(catalog.iter().any(|m| m.key == "xdu"));
        assert_eq!(recommended_metric_keys().len(), 6);
    }

    #[test]
    fn parses_all_41_metrics_including_xdu_from_official_and_custom_rank() {
        let payload: Value = serde_json::from_str(
            r#"{
            "code": 200,
            "data": {
                "officialRank": {
                    "all": {
                        "issn": "0028-0836",
                        "eissn": "1476-4687",
                        "publisher": "Nature Portfolio",
                        "subjectArea": "Multidisciplinary",
                        "sciif": "50.5",
                        "sci": "Q1",
                        "sciif5": "54.2",
                        "jci": "11.4",
                        "ssci": "Q1",
                        "ahci": "AHCI",
                        "esi": "Biology",
                        "ccf": "A",
                        "eii": "EI",
                        "fms": "T1",
                        "utd24": "UTD24",
                        "ajg": "4*",
                        "ft50": "FT50",
                        "sciBase": "1区",
                        "sciUp": "1区",
                        "sciUpSmall": "综合性期刊 1区",
                        "sciUpTop": "Top",
                        "sciWarn": "无",
                        "cscd": "CSCD-C",
                        "zhongguokejihexin": "科技核心",
                        "pku": "北大核心",
                        "cssci": "CSSCI",
                        "swufe": "A+",
                        "cufe": "AA",
                        "uibe": "A",
                        "sdufe": "特类",
                        "swjtu": "A++",
                        "ruc": "A+",
                        "xmu": "一类",
                        "sjtu": "A档",
                        "fdu": "A",
                        "hhu": "A",
                        "cqu": "T1",
                        "nju": "A",
                        "xju": "A",
                        "cug": "T1",
                        "cju": "A",
                        "zju": "TOP",
                        "scu": "A-",
                        "cpu": "A"
                    }
                },
                "customRank": {
                    "rankInfo": [
                        {
                            "uuid": "u-xdu-001",
                            "abbName": "xdu",
                            "fullName": "西安电子科技大学",
                            "oneRankText": "西电A类",
                            "twoRankText": "西电B类"
                        }
                    ],
                    "rank": ["u-xdu-001&&&1"]
                }
            }
        }"#,
        )
        .unwrap();

        let parsed = parse_easyscholar_response("Nature", &payload).unwrap();
        assert_eq!(parsed.issn.as_deref(), Some("0028-0836"));
        assert_eq!(parsed.publisher.as_deref(), Some("Nature Portfolio"));
        assert_eq!(parsed.metrics.get("sciif").map(String::as_str), Some("50.5"));
        assert_eq!(parsed.metrics.get("sciUp").map(String::as_str), Some("1区"));
        assert_eq!(parsed.metrics.get("ccf").map(String::as_str), Some("A"));
        assert_eq!(
            parsed.metrics.get("xdu").map(String::as_str),
            Some("西电A类")
        );
        // Verify every single one of the 41 catalog keys is populated!
        for def in metric_catalog() {
            assert!(
                parsed.metrics.contains_key(&def.key),
                "missing metric key: {}",
                def.key
            );
        }
    }

    #[tokio::test]
    async fn caches_for_one_year_and_degrades_gracefully_on_failure() {
        let db = Database::open_in_memory().unwrap();
        let proj = db
            .run(|conn| {
                crate::projects::create_project(
                    conn,
                    crate::models::CreateProjectInput {
                        name: "Metrics Project".into(),
                        description: "".into(),
                        source_mode: Some("local_import".into()),
                        template_id: None,
                        download_limit: Some(20),
                        selected_metrics: vec!["sciif".into(), "xdu".into()],
                        ..Default::default()
                    },
                )
            })
            .await
            .unwrap();

        let pid = proj.id.clone();
        db.run(move |conn| {
            crate::dedup::ingest_papers_batch(
                conn,
                &pid,
                vec![
                    crate::models::PaperCandidate {
                        pmid: Some("1".into()),
                        doi: None,
                        title: "Paper One".into(),
                        authors: vec![],
                        journal_full: Some("Nature".into()),
                        journal_abbr: None,
                        publication_year: Some(2024),
                        keywords: vec![],
                        abstract_text: None,
                        extra_fields: Default::default(),
                        raw_record: None,
                        source_type: "wos".into(),
                        source_file: None,
                    },
                    crate::models::PaperCandidate {
                        pmid: Some("2".into()),
                        doi: None,
                        title: "Paper Two".into(),
                        authors: vec![],
                        journal_full: Some("nature".into()), // same journal after norm -> deduped!
                        journal_abbr: None,
                        publication_year: Some(2025),
                        keywords: vec![],
                        abstract_text: None,
                        extra_fields: Default::default(),
                        raw_record: None,
                        source_type: "wos".into(),
                        source_file: None,
                    },
                ],
            )
        })
        .await
        .unwrap();

        let mock = MockEasyScholarClient {
            calls: AtomicUsize::new(0),
            payload: Some(json!({
                "code": 200,
                "data": {
                    "officialRank": { "all": { "sciif": "50.5", "xdu": "A类" } }
                }
            })),
        };
        let limiter = EasyScholarRateLimiter::with_interval_ms(0);

        // 1st run: 2 papers share 1 unique journal -> exactly 1 API call
        let r1 = refresh_project_journal_metrics(&db, &mock, &limiter, &proj.id, Some("es-key"), false, None)
            .await
            .unwrap();
        assert_eq!(r1.total_unique_journals, 1);
        assert_eq!(r1.fetched_from_api, 1);
        assert_eq!(mock.calls.load(Ordering::SeqCst), 1);

        // 2nd run within 1 year -> 100% cache hit, 0 API calls
        let r2 = refresh_project_journal_metrics(&db, &mock, &limiter, &proj.id, Some("es-key"), false, None)
            .await
            .unwrap();
        assert_eq!(r2.cache_hits, 1);
        assert_eq!(r2.fetched_from_api, 0);
        assert_eq!(mock.calls.load(Ordering::SeqCst), 1);

        // Expire cache manually & simulate API outage -> gracefully degrades to stale cache!
        db.run(|conn| {
            conn.execute("UPDATE journal_metrics_cache SET expires_at = 1", [])?;
            Ok(())
        })
        .await
        .unwrap();

        let failing_mock = MockEasyScholarClient {
            calls: AtomicUsize::new(0),
            payload: None,
        };
        let r3 = refresh_project_journal_metrics(
            &db,
            &failing_mock,
            &limiter,
            &proj.id,
            Some("es-key"),
            false,
            None,
        )
        .await
        .unwrap();
        assert_eq!(r3.cache_hits, 1);
        assert_eq!(r3.failed_or_missing, 0);

        let pid_map = proj.id.clone();
        let metrics_map = db
            .run(move |conn| get_project_journal_metrics_map(conn, &pid_map))
            .await
            .unwrap();
        assert_eq!(metrics_map.len(), 2);
        for dto in metrics_map.values() {
            assert_eq!(dto.metrics.get("xdu").map(String::as_str), Some("A类"));
        }

        // Cancelled token skips Stage 1 immediately without calling client
        let cancel_tok = CancellationToken::new();
        cancel_tok.cancel();
        let spy_mock = MockEasyScholarClient {
            calls: AtomicUsize::new(0),
            payload: Some(json!({"code": 200, "data": {"officialRank": {"all": {"sciif": "99"}}}})),
        };
        let r4 = refresh_project_journal_metrics(
            &db,
            &spy_mock,
            &limiter,
            &proj.id,
            Some("es-key"),
            true,
            Some(&cancel_tok),
        )
        .await
        .unwrap();
        assert_eq!(r4.fetched_from_api, 0);
        assert_eq!(spy_mock.calls.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn easyscholar_network_error_never_leaks_secret_key() {
        let client = reqwest::Client::new();
        let secret = "ES_SUPER_SECRET_KEY_998877";
        let err = client
            .get("http://127.0.0.1:1/open/getPublicationRank")
            .query(&[("secretKey", secret), ("publicationName", "Nature")])
            .send()
            .await
            .unwrap_err();
        let sanitized = format_sanitized_reqwest_error("EasyScholar 请求失败", err, secret);
        assert!(!sanitized.contains(secret));
        assert!(!sanitized.contains("secretKey="));
    }

    #[tokio::test]
    async fn m4_multitier_journal_fallback_strips_parenthetical_and_caches_alias_with_progress() {
        assert_eq!(
            build_journal_lookup_candidates(
                Some("Lancet (London, England)"),
                Some("Lancet")
            ),
            vec!["Lancet (London, England)".to_string(), "Lancet".to_string()]
        );
        assert_eq!(
            build_journal_lookup_candidates(
                Some("BMJ (Clinical research ed.)"),
                Some("BMJ")
            ),
            vec!["BMJ (Clinical research ed.)".to_string(), "BMJ".to_string()]
        );

        let db = Database::open_in_memory().unwrap();
        let proj = db
            .run(|conn| {
                crate::projects::create_project(
                    conn,
                    crate::models::CreateProjectInput {
                        name: "M4 Fallback Project".into(),
                        source_mode: Some("pubmed_online".into()),
                        selected_metrics: vec!["sciif".into()],
                        ..Default::default()
                    },
                )
            })
            .await
            .unwrap();
        let pid = proj.id.clone();
        db.run(move |conn| {
            crate::dedup::ingest_papers_batch(
                conn,
                &pid,
                vec![crate::models::PaperCandidate {
                    pmid: Some("40001".into()),
                    doi: None,
                    title: "Lancet Clinical Study".into(),
                    authors: vec![],
                    journal_full: Some("Lancet (London, England)".into()),
                    journal_abbr: Some("Lancet".into()),
                    publication_year: Some(2025),
                    keywords: vec![],
                    abstract_text: None,
                    extra_fields: Default::default(),
                    raw_record: None,
                    source_type: "pubmed_online".into(),
                    source_file: None,
                }],
            )
        })
        .await
        .unwrap();

        struct FallbackMockClient {
            queried: std::sync::Mutex<Vec<String>>,
        }
        #[async_trait]
        impl EasyScholarClient for FallbackMockClient {
            async fn fetch_publication_rank(
                &self,
                journal_name: &str,
                _secret_key: &str,
            ) -> AppResult<Value> {
                self.queried.lock().unwrap().push(journal_name.to_string());
                if journal_name == "Lancet" {
                    Ok(json!({
                        "code": 200,
                        "data": { "officialRank": { "all": { "sciif": "98.4", "sciUp": "1区" } } }
                    }))
                } else {
                    Ok(json!({ "code": 200, "data": null }))
                }
            }
        }

        let client = FallbackMockClient {
            queried: std::sync::Mutex::new(Vec::new()),
        };
        let progress_hits = Arc::new(std::sync::Mutex::new(Vec::new()));
        let progress_hits_c = Arc::clone(&progress_hits);
        let cb = move |u: JournalMetricsProgressUpdate| {
            progress_hits_c
                .lock()
                .unwrap()
                .push((u.processed, u.total_unique_journals, u.current_journal));
        };

        let res = refresh_project_journal_metrics_with_progress(
            &db,
            &client,
            &EasyScholarRateLimiter::with_interval_ms(0),
            &proj.id,
            Some("es-key"),
            false,
            None,
            Some(&cb),
        )
        .await
        .unwrap();

        assert_eq!(res.fetched_from_api, 1);
        assert_eq!(res.failed_or_missing, 0);
        assert_eq!(
            *client.queried.lock().unwrap(),
            vec!["Lancet (London, England)".to_string(), "Lancet".to_string()]
        );
        assert_eq!(progress_hits.lock().unwrap().len(), 1);

        // Both `"lancet"` and primary alias `"lancet (london, england)"` are cached!
        let pid_map = proj.id.clone();
        let (map, primary_alias, uncached) = db
            .run(move |conn| {
                let m = get_project_journal_metrics_map(conn, &pid_map)?;
                let alias = load_cached_journal_metrics(conn, "lancet (london, england)")?;
                let unc = count_uncached_project_journals(conn, &pid_map)?;
                Ok((m, alias, unc))
            })
            .await
            .unwrap();
        assert_eq!(map.len(), 1);
        assert_eq!(
            map.values().next().unwrap().metrics.get("sciif").map(String::as_str),
            Some("98.4")
        );
        assert!(primary_alias.is_some());
        assert_eq!(uncached, 0);
    }
}
