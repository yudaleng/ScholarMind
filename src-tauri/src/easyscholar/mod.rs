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
/// Uses dual-key lookup: tries `normalize_journal_name(journal_full)` first, and if not found,
/// falls back to `normalize_journal_name(journal_abbr)` to maximize cache hits across sources.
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
        let full_norm = j_full
            .as_deref()
            .map(normalize_journal_name)
            .filter(|s| !s.is_empty());
        let abbr_norm = j_abbr
            .as_deref()
            .map(normalize_journal_name)
            .filter(|s| !s.is_empty());

        let mut hit = None;
        if let Some(ref nf) = full_norm {
            hit = lookup(nf)?;
        }
        if hit.is_none() {
            if let Some(ref na) = abbr_norm {
                if full_norm.as_deref() != Some(na.as_str()) {
                    hit = lookup(na)?;
                }
            }
        }
        if let Some(dto) = hit {
            out.insert(paper_id, dto);
        }
    }

    Ok(out)
}

pub fn collect_project_unique_journals(
    conn: &Connection,
    project_id: &str,
) -> AppResult<Vec<(String, String)>> {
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

    let mut seen = HashSet::new();
    let mut unique = Vec::new();
    for (j_full, j_abbr) in rows {
        let chosen = j_full
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or_else(|| j_abbr.as_deref().map(str::trim).filter(|s| !s.is_empty()));
        if let Some(raw) = chosen {
            let norm = normalize_journal_name(raw);
            if !norm.is_empty() && seen.insert(norm.clone()) {
                unique.push((norm, raw.to_string()));
            }
        }
    }

    Ok(unique)
}

pub fn count_uncached_project_journals(conn: &Connection, project_id: &str) -> AppResult<usize> {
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

    let mut seen_primary = HashSet::new();
    let mut uncached = 0usize;
    for (j_full, j_abbr) in rows {
        let full_norm = j_full
            .as_deref()
            .map(normalize_journal_name)
            .filter(|s| !s.is_empty());
        let abbr_norm = j_abbr
            .as_deref()
            .map(normalize_journal_name)
            .filter(|s| !s.is_empty());
        let Some(primary) = full_norm.as_deref().or(abbr_norm.as_deref()) else {
            continue;
        };
        if !seen_primary.insert(primary.to_string()) {
            continue;
        }
        let full_ok = match &full_norm {
            Some(nf) => load_cached_journal_metrics(conn, nf)?.is_some_and(|c| !c.is_expired),
            None => false,
        };
        let abbr_ok = if full_ok {
            true
        } else {
            match &abbr_norm {
                Some(na) if full_norm.as_deref() != Some(na.as_str()) => {
                    load_cached_journal_metrics(conn, na)?.is_some_and(|c| !c.is_expired)
                }
                _ => false,
            }
        };
        if !full_ok && !abbr_ok {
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
    let pid = project_id.to_string();
    let unique_journals = db
        .run(move |conn| collect_project_unique_journals(conn, &pid))
        .await?;

    let total_unique_journals = unique_journals.len();
    let key_opt = api_key.map(str::trim).filter(|k| !k.is_empty());

    if key_opt.is_none() {
        let mut cache_hits = 0usize;
        for (norm, _) in &unique_journals {
            let n = norm.clone();
            if db
                .run(move |conn| load_cached_journal_metrics(conn, &n))
                .await?
                .is_some()
            {
                cache_hits += 1;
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

    for (norm, raw) in unique_journals {
        if cancel.is_some_and(CancellationToken::is_cancelled) {
            break;
        }
        let norm_check = norm.clone();
        let cached = db
            .run(move |conn| load_cached_journal_metrics(conn, &norm_check))
            .await?;

        if let Some(existing) = &cached {
            if !force_refresh && !existing.is_expired {
                cache_hits += 1;
                continue;
            }
        }

        if let Some(tok) = cancel {
            tokio::select! {
                _ = tok.cancelled() => break,
                _ = limiter.wait_turn() => {}
            }
        } else {
            limiter.wait_turn().await;
        }

        let fetch_res = if let Some(tok) = cancel {
            tokio::select! {
                _ = tok.cancelled() => break,
                res = client.fetch_publication_rank(&raw, secret_key) => res,
            }
        } else {
            client.fetch_publication_rank(&raw, secret_key).await
        };

        match fetch_res {
            Ok(root) => match parse_easyscholar_response(&raw, &root) {
                Ok(parsed) => {
                    db.run(move |conn| save_cached_journal_metrics(conn, &parsed))
                        .await?;
                    fetched_from_api += 1;
                }
                Err(err) => {
                    log::warn!("EasyScholar 解析失败 ({}): {}", raw, err);
                    if cached.is_some() {
                        cache_hits += 1;
                    } else {
                        failed_or_missing += 1;
                    }
                }
            },
            Err(err) => {
                log::warn!("EasyScholar 请求失败 ({}): {}", raw, err);
                if cached.is_some() {
                    cache_hits += 1;
                } else {
                    failed_or_missing += 1;
                }
            }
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
}
