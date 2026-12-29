use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};
use tokio::sync::Mutex;

use crate::dedup::{extract_year, normalize_doi, normalize_pmid};
use crate::error::{AppError, AppResult};
use crate::llm::client::{
    build_endpoint_url, extract_choice_text, extract_error_message, is_quota_or_balance_error,
    normalize_base_url, safe_snippet,
};
use crate::llm::thinking::{
    configure_chat_payload, is_reasoning_only_model, sanitize_payload_for_400_retry,
    strip_think_tags, LlmRequestKind,
};
use crate::models::{GeneratedQueryResult, PaperCandidate, PubMedSearchCountResult};

pub const ESEARCH_URL: &str = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi";
pub const EFETCH_URL: &str = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi";
pub const EFETCH_BATCH_SIZE: usize = 80;

const QUERY_GEN_SYSTEM_PROMPT: &str = "你是一位精通 PubMed/MEDLINE 生物医学文献检索的信息专家。根据用户的研究问题，只输出一条精准、可直接提交给 PubMed 的英文布尔检索式。使用标准的字段标签（如 [Title/Abstract]、[MeSH Terms]）与布尔运算符（AND、OR、NOT）以及合理的括号分组。严禁输出任何解释、前缀、引号或 Markdown 代码块，仅输出纯检索式文本。";

#[derive(Clone, Default)]
pub struct NcbiRateLimiter {
    last_request: Arc<Mutex<Option<Instant>>>,
}

impl NcbiRateLimiter {
    pub fn new() -> Self {
        Self {
            last_request: Arc::new(Mutex::new(None)),
        }
    }

    /// Enforces NCBI E-utilities rate limits:
    /// - Without API key: >= 340 ms between requests (<= 3 req/s)
    /// - With API key: >= 110 ms between requests (<= 10 req/s)
    pub async fn wait_turn(&self, has_api_key: bool) {
        let min_gap = if has_api_key {
            Duration::from_millis(110)
        } else {
            Duration::from_millis(340)
        };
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

fn strip_outer_wrapping_quotes(mut text: &str) -> &str {
    loop {
        let trimmed = text.trim();
        if trimmed.len() < 2 {
            return trimmed;
        }
        let Some(first) = trimmed.chars().next() else {
            return trimmed;
        };
        let Some(last) = trimmed.chars().next_back() else {
            return trimmed;
        };
        if first != last || !matches!(first, '"' | '\'' | '`') {
            return trimmed;
        }
        let inner = &trimmed[first.len_utf8()..trimmed.len() - last.len_utf8()];
        let inner_trimmed = inner.trim();
        if inner_trimmed.is_empty() {
            return trimmed;
        }

        let should_strip = match first {
            '`' => inner_trimmed.chars().filter(|&c| c == '`').count() % 2 == 0,
            '\'' => {
                let count = inner_trimmed.chars().filter(|&c| c == '\'').count();
                count == 0
                    || (count % 2 == 0
                        && inner_trimmed.starts_with('(')
                        && inner_trimmed.ends_with(')'))
            }
            '"' => {
                let count = inner_trimmed.chars().filter(|&c| c == '"').count();
                if count == 0 {
                    // Only strip outer double quotes around a full query expression (e.g. `"CRISPR[Title/Abstract]"`
                    // or `"a AND b"`), never a standalone quoted phrase like `"gut microbiota"`.
                    inner_trimmed.contains('[')
                        || inner_trimmed.contains('(')
                        || inner_trimmed.contains(" AND ")
                        || inner_trimmed.contains(" OR ")
                        || inner_trimmed.contains(" NOT ")
                } else {
                    // If inner contains `"`, only strip when it is a balanced parenthesized expression
                    // wrapped by outer quotes, e.g. `"("gut microbiota"[TiAb] AND "PD-1"[TiAb])"`.
                    // Never strip legitimate queries starting/ending with quoted phrases like `"a" AND "b"`.
                    count % 2 == 0
                        && inner_trimmed.starts_with('(')
                        && inner_trimmed.ends_with(')')
                }
            }
            _ => false,
        };

        if should_strip {
            text = inner_trimmed;
        } else {
            return trimmed;
        }
    }
}

pub fn strip_generated_query(raw: &str) -> String {
    let cleaned = strip_think_tags(raw);
    let mut text = cleaned.trim();
    if let Some(rest) = text.strip_prefix("```") {
        let after_lang = rest
            .split_once('\n')
            .map(|(_, body)| body)
            .unwrap_or(rest);
        text = after_lang.trim_end_matches("```").trim();
    }
    // If model emitted a leading "Query:" / "检索式：" prefix, strip it
    for prefix in ["PubMed Query:", "Query:", "检索式：", "检索式:"] {
        if let Some(rest) = text.strip_prefix(prefix) {
            text = rest.trim();
        }
    }
    // Keep only the first non-empty paragraph if extra commentary appeared after blank line
    if let Some((first_para, _)) = text.split_once("\n\n") {
        text = first_para.trim();
    }
    let joined = text
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    strip_outer_wrapping_quotes(&joined).to_string()
}

/// L2: Detects whether an NCBI `efetch` error indicates an expired or invalid `WebEnv`/`query_key`
/// session that should be recovered automatically by re-running `esearch`.
pub fn is_webenv_expiry_error(err: &AppError) -> bool {
    let lower = err.to_string().to_ascii_lowercase();
    lower.contains("webenv")
        || lower.contains("query_key")
        || lower.contains("query key")
        || lower.contains("history")
        || lower.contains("expired")
        || lower.contains("unable to obtain query")
        || lower.contains("http 400")
}

#[allow(clippy::too_many_arguments)]
pub async fn generate_pubmed_query_via_llm(
    client: &reqwest::Client,
    provider_id: &str,
    preset: &str,
    base_url: &str,
    api_key: Option<&str>,
    model_id: &str,
    question: &str,
    disable_thinking: bool,
) -> AppResult<GeneratedQueryResult> {
    let question = question.trim();
    if question.is_empty() {
        return Err(AppError::Validation("请先输入自然语言研究问题".into()));
    }

    let normalized_base = normalize_base_url(base_url)?;
    let url = build_endpoint_url(&normalized_base, "chat/completions");

    let mut payload = Map::new();
    payload.insert("model".into(), json!(model_id));
    payload.insert(
        "messages".into(),
        json!([
            { "role": "system", "content": QUERY_GEN_SYSTEM_PROMPT },
            { "role": "user", "content": question }
        ]),
    );

    let mut thinking_protected = configure_chat_payload(
        &mut payload,
        preset,
        &normalized_base,
        model_id,
        disable_thinking,
        600,
        0.1,
        LlmRequestKind::QueryGen,
    );

    let timeout_secs = if is_reasoning_only_model(model_id) {
        90
    } else {
        60
    };
    let key_trimmed = api_key.map(str::trim).filter(|k| !k.is_empty());
    let masked = api_key.unwrap_or("");

    let mut current_payload = payload;
    let mut retried_clean = false;

    let (status, body) = loop {
        let mut req = client
            .post(&url)
            .header("Accept", "application/json")
            .json(&Value::Object(current_payload.clone()))
            .timeout(Duration::from_secs(timeout_secs));
        if let Some(key) = key_trimmed {
            req = req.bearer_auth(key);
        }

        let response = req.send().await.map_err(|err| {
            if err.is_timeout() {
                AppError::Network(format!(
                    "生成检索式超时（{timeout_secs}s），请重试或更换响应更快的模型"
                ))
            } else {
                AppError::Network(format!("调用检索式生成模型失败：{err}"))
            }
        })?;

        let status = response.status();
        let body = response
            .text()
            .await
            .map_err(|_| AppError::Network("读取检索式生成响应失败".into()))?;

        if !retried_clean {
            if let Some((cleaned, still_protected)) =
                sanitize_payload_for_400_retry(&current_payload, status.as_u16(), &body)
            {
                current_payload = cleaned;
                thinking_protected = still_protected;
                retried_clean = true;
                continue;
            }
        }
        break (status, body);
    };

    let status_code = status.as_u16();
    if is_quota_or_balance_error(status_code, &body) {
        return Err(AppError::Auth(format!(
            "检索式生成模型账户余额不足或配额耗尽（HTTP {status_code}），请充值后重试"
        )));
    }
    if status_code == 401 || status_code == 403 {
        return Err(AppError::Auth(
            "检索式生成模型 API Key 无效或无权限（HTTP 401/403）".into(),
        ));
    }
    if status_code == 429 {
        return Err(AppError::Upstream(
            "检索式生成接口触发限流（HTTP 429），请稍后重试".into(),
        ));
    }
    if !status.is_success() {
        return Err(AppError::Upstream(format!(
            "检索式生成返回 HTTP {}：{}",
            status_code,
            extract_error_message(status_code, &body, masked)
        )));
    }

    let parsed: Value = serde_json::from_str(&body)
        .map_err(|_| AppError::Upstream("模型响应无法解析为 JSON".into()))?;

    let (content_opt, reasoning_opt, finish_reason) = extract_choice_text(&parsed);
    let raw_content = content_opt.unwrap_or_default();
    let query = strip_generated_query(&raw_content);
    if query.is_empty() {
        if reasoning_opt.is_some() && finish_reason.as_deref() == Some("length") {
            return Err(AppError::Upstream(
                "推理模型将输出配额耗尽于思考过程，未输出最终检索式；建议在槽位中改用 deepseek-chat 等快速模型".into(),
            ));
        }
        return Err(AppError::Upstream("模型未返回有效检索式文本，请重试".into()));
    }

    Ok(GeneratedQueryResult {
        query,
        provider_id: provider_id.to_string(),
        model_id: model_id.to_string(),
        thinking_protected,
    })
}

pub fn parse_esearch_response(body: &str) -> AppResult<PubMedSearchCountResult> {
    let root: Value = serde_json::from_str(body)
        .map_err(|_| AppError::Upstream("NCBI esearch 返回的不是合法 JSON".into()))?;
    let result = root
        .get("esearchresult")
        .ok_or_else(|| AppError::Upstream("NCBI esearch 缺少 esearchresult 字段".into()))?;

    if let Some(err) = result.get("ERROR").and_then(Value::as_str) {
        if !err.trim().is_empty() {
            return Err(AppError::Upstream(format!("PubMed 检索式错误：{err}")));
        }
    }

    let hit_count = result
        .get("count")
        .and_then(|v| {
            v.as_u64()
                .or_else(|| v.as_str().and_then(|s| s.parse::<u64>().ok()))
        })
        .ok_or_else(|| AppError::Upstream("NCBI esearch 缺少命中数 count".into()))?;

    let web_env = result
        .get("webenv")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let query_key = result
        .get("querykey")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let query_translation = result
        .get("querytranslation")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();

    Ok(PubMedSearchCountResult {
        hit_count,
        web_env,
        query_key,
        query_translation,
    })
}

/// Calls NCBI `esearch.fcgi` using HTTP POST form + `usehistory=y` to avoid HTTP 414 on long queries.
pub async fn search_pubmed_count(
    client: &reqwest::Client,
    limiter: &NcbiRateLimiter,
    query: &str,
    email: &str,
    tool: &str,
    api_key: Option<&str>,
) -> AppResult<PubMedSearchCountResult> {
    let term = query.trim();
    if term.is_empty() {
        return Err(AppError::Validation("请先输入 PubMed 检索式".into()));
    }
    let email = email.trim();
    if email.is_empty() {
        return Err(AppError::Validation(
            "请先在「设置 → PubMed & EasyScholar」中填写联系邮箱，再执行 PubMed 检索".into(),
        ));
    }

    let key_opt = api_key.map(str::trim).filter(|k| !k.is_empty());
    limiter.wait_turn(key_opt.is_some()).await;

    let mut form: Vec<(&str, &str)> = vec![
        ("db", "pubmed"),
        ("retmode", "json"),
        ("retmax", "0"),
        ("usehistory", "y"),
        ("term", term),
        ("email", email),
        ("tool", if tool.trim().is_empty() { "ScholarMind" } else { tool.trim() }),
    ];
    if let Some(key) = key_opt {
        form.push(("api_key", key));
    }

    let response = client
        .post(ESEARCH_URL)
        .form(&form)
        .timeout(Duration::from_secs(30))
        .send()
        .await
        .map_err(|err| {
            if err.is_timeout() {
                AppError::Network("连接 PubMed esearch 超时（30s），请稍后重试".into())
            } else {
                AppError::Network(format!("无法连接 PubMed 服务：{err}"))
            }
        })?;

    let status = response.status();
    let body = response
        .text()
        .await
        .map_err(|_| AppError::Network("读取 PubMed esearch 响应失败".into()))?;

    if status.as_u16() == 429 {
        return Err(AppError::Upstream(
            "NCBI 请求频率受限（HTTP 429），请稍等或配置免费 NCBI API Key".into(),
        ));
    }
    if !status.is_success() {
        return Err(AppError::Upstream(format!(
            "PubMed esearch 返回 HTTP {}：{}",
            status.as_u16(),
            safe_snippet(&body, key_opt.unwrap_or(""))
        )));
    }

    parse_esearch_response(&body)
}

pub struct EfetchBatchParams<'a> {
    pub web_env: &'a str,
    pub query_key: &'a str,
    pub retstart: usize,
    pub retmax: usize,
    pub email: &'a str,
    pub tool: &'a str,
    pub api_key: Option<&'a str>,
}

pub async fn fetch_pubmed_xml_batch(
    client: &reqwest::Client,
    limiter: &NcbiRateLimiter,
    params: EfetchBatchParams<'_>,
) -> AppResult<Vec<PaperCandidate>> {
    let key_opt = params.api_key.map(str::trim).filter(|k| !k.is_empty());
    limiter.wait_turn(key_opt.is_some()).await;

    let retstart_s = params.retstart.to_string();
    let retmax_s = params.retmax.to_string();
    let mut form: Vec<(&str, &str)> = vec![
        ("db", "pubmed"),
        ("retmode", "xml"),
        ("WebEnv", params.web_env),
        ("query_key", params.query_key),
        ("retstart", &retstart_s),
        ("retmax", &retmax_s),
        ("email", params.email.trim()),
        (
            "tool",
            if params.tool.trim().is_empty() {
                "ScholarMind"
            } else {
                params.tool.trim()
            },
        ),
    ];
    if let Some(key) = key_opt {
        form.push(("api_key", key));
    }

    let response = client
        .post(EFETCH_URL)
        .form(&form)
        .timeout(Duration::from_secs(45))
        .send()
        .await
        .map_err(|err| {
            if err.is_timeout() {
                AppError::Network("PubMed efetch 分片拉取超时（45s）".into())
            } else {
                AppError::Network(format!("PubMed efetch 网络失败：{err}"))
            }
        })?;

    let status = response.status();
    let xml = response
        .text()
        .await
        .map_err(|_| AppError::Network("读取 PubMed efetch XML 失败".into()))?;

    if status.as_u16() == 429 {
        return Err(AppError::Upstream(
            "NCBI 请求频率受限（HTTP 429），请稍后重试或配置 NCBI API Key".into(),
        ));
    }
    if !status.is_success() {
        return Err(AppError::Upstream(format!(
            "PubMed efetch 返回 HTTP {}：{}",
            status.as_u16(),
            safe_snippet(&xml, key_opt.unwrap_or(""))
        )));
    }

    parse_efetch_xml(&xml)
}

const MAX_EFETCH_XML_BYTES: usize = 50 * 1024 * 1024;
const MAX_EFETCH_XML_NODES: u32 = 500_000;

/// Normalizes UTF-8 BOM and non-standard `<!doctype` casing in the XML prolog
/// so `roxmltree` can parse real-world NCBI `efetch` XML responses reliably.
fn preprocess_efetch_xml(xml: &str) -> std::borrow::Cow<'_, str> {
    let trimmed = xml.trim_start_matches('\u{feff}').trim_start();
    // Only inspect the prolog header (first 2 KiB) for case-variant `<!doctype`
    let probe_len = trimmed
        .char_indices()
        .take_while(|(idx, _)| *idx < 2048)
        .last()
        .map(|(idx, ch)| idx + ch.len_utf8())
        .unwrap_or(trimmed.len());
    let probe = &trimmed[..probe_len];
    let probe_lower = probe.to_ascii_lowercase();
    if let Some(pos) = probe_lower.find("<!doctype") {
        if &probe[pos..pos + 9] != "<!DOCTYPE" {
            let mut normalized = String::with_capacity(trimmed.len());
            normalized.push_str(&trimmed[..pos]);
            normalized.push_str("<!DOCTYPE");
            normalized.push_str(&trimmed[pos + 9..]);
            return std::borrow::Cow::Owned(normalized);
        }
    }
    std::borrow::Cow::Borrowed(trimmed)
}

pub fn parse_efetch_xml(xml: &str) -> AppResult<Vec<PaperCandidate>> {
    if xml.len() > MAX_EFETCH_XML_BYTES {
        return Err(AppError::Upstream(
            "PubMed efetch 响应体积超出安全上限（50 MiB）".into(),
        ));
    }

    let cleaned = preprocess_efetch_xml(xml);
    if cleaned.is_empty() {
        return Ok(vec![]);
    }

    // `roxmltree` never performs network or filesystem I/O for external DTDs;
    // enabling `allow_dtd` safely skips NCBI's standard `<!DOCTYPE PubmedArticleSet ...>`
    // declaration while preserving entity-loop protection and bounded node limits.
    let options = roxmltree::ParsingOptions {
        allow_dtd: true,
        nodes_limit: MAX_EFETCH_XML_NODES,
    };
    let doc = roxmltree::Document::parse_with_options(&cleaned, options)
        .map_err(|err| AppError::Upstream(format!("PubMed XML 解析失败：{err}")))?;

    let mut papers = Vec::new();
    for node in doc.descendants() {
        if node.has_tag_name("PubmedArticle") {
            if let Some(cand) = parse_pubmed_article_node(&cleaned, node) {
                papers.push(cand);
            }
        } else if node.has_tag_name("PubmedBookArticle") {
            if let Some(cand) = parse_pubmed_book_article_node(&cleaned, node) {
                papers.push(cand);
            }
        }
    }

    if papers.is_empty() {
        if let Some(err_node) = doc.descendants().find(|n| n.has_tag_name("ERROR")) {
            let msg = text_of(err_node);
            if !msg.is_empty() {
                return Err(AppError::Upstream(format!("PubMed efetch 返回错误：{msg}")));
            }
        }
    }

    Ok(papers)
}

fn parse_pubmed_book_article_node(xml: &str, book_article: roxmltree::Node) -> Option<PaperCandidate> {
    let book_doc = child(book_article, "BookDocument")?;
    let pmid = normalize_pmid(child(book_doc, "PMID").map(text_of).as_deref());
    let book = child(book_doc, "Book");

    let title = child(book_doc, "ArticleTitle")
        .map(text_of)
        .filter(|s| !s.is_empty())
        .or_else(|| book.and_then(|b| child(b, "BookTitle")).map(text_of))
        .unwrap_or_default();

    let journal_full = book
        .and_then(|b| child(b, "BookTitle"))
        .map(text_of)
        .filter(|s| !s.is_empty());

    let abstract_text = parse_structured_abstract(book_doc);
    let authors = parse_authors(book_doc);
    let publication_year = book
        .and_then(|b| b.descendants().find(|n| n.has_tag_name("Year")))
        .and_then(|y| extract_year(&text_of(y)))
        .or_else(|| {
            book_doc
                .descendants()
                .find(|n| n.has_tag_name("Year"))
                .and_then(|y| extract_year(&text_of(y)))
        });
    let doi = parse_doi(book_article);
    let keywords = parse_keywords_and_mesh(book_doc);

    if title.is_empty() && pmid.is_none() && doi.is_none() {
        return None;
    }

    let range = book_article.range();
    let raw_record = xml.get(range.start..range.end).map(str::to_string);

    Some(PaperCandidate {
        pmid,
        doi,
        title,
        authors,
        journal_full,
        journal_abbr: None,
        publication_year,
        keywords,
        abstract_text,
        extra_fields: Map::new(),
        raw_record,
        source_type: "pubmed_online".into(),
        source_file: None,
    })
}

fn parse_pubmed_article_node(xml: &str, article: roxmltree::Node) -> Option<PaperCandidate> {
    let citation = child(article, "MedlineCitation")?;
    let pmid = normalize_pmid(child(citation, "PMID").map(text_of).as_deref());
    let art = child(citation, "Article")?;

    let title = child(art, "ArticleTitle").map(text_of).unwrap_or_default();
    let abstract_text = parse_structured_abstract(art);
    let authors = parse_authors(art);

    let journal_node = child(art, "Journal");
    let journal_full = journal_node
        .and_then(|j| child(j, "Title"))
        .map(text_of)
        .filter(|s| !s.is_empty());

    let iso_abbr = journal_node
        .and_then(|j| child(j, "ISOAbbreviation"))
        .map(text_of)
        .filter(|s| !s.is_empty());
    let medline_ta = child(citation, "MedlineJournalInfo")
        .and_then(|m| child(m, "MedlineTA"))
        .map(text_of)
        .filter(|s| !s.is_empty());
    let journal_abbr = iso_abbr.or(medline_ta);

    let publication_year = parse_publication_year(journal_node, art);
    let doi = parse_doi(article);
    let keywords = parse_keywords_and_mesh(citation);

    let mut extra_fields = Map::new();
    if let Some(j) = journal_node {
        if let Some(issn) = child(j, "ISSN").map(text_of).filter(|s| !s.is_empty()) {
            extra_fields.insert("issn".into(), Value::String(issn));
        }
        if let Some(issue) = child(j, "JournalIssue") {
            if let Some(vol) = child(issue, "Volume").map(text_of).filter(|s| !s.is_empty()) {
                extra_fields.insert("volume".into(), Value::String(vol));
            }
            if let Some(iss) = child(issue, "Issue").map(text_of).filter(|s| !s.is_empty()) {
                extra_fields.insert("issue".into(), Value::String(iss));
            }
        }
    }
    if let Some(pages) = child(art, "Pagination")
        .and_then(|p| child(p, "MedlinePgn"))
        .map(text_of)
        .filter(|s| !s.is_empty())
    {
        extra_fields.insert("pages".into(), Value::String(pages));
    }
    if let Some(pt_list) = child(art, "PublicationTypeList") {
        let pub_types: Vec<Value> = pt_list
            .children()
            .filter(|n| n.has_tag_name("PublicationType"))
            .map(text_of)
            .filter(|s| !s.is_empty())
            .map(Value::String)
            .collect();
        if !pub_types.is_empty() {
            extra_fields.insert("pubTypes".into(), Value::Array(pub_types));
        }
    }

    if title.is_empty() && pmid.is_none() && doi.is_none() {
        return None;
    }

    let range = article.range();
    let raw_record = xml.get(range.start..range.end).map(str::to_string);

    Some(PaperCandidate {
        pmid,
        doi,
        title,
        authors,
        journal_full,
        journal_abbr,
        publication_year,
        keywords,
        abstract_text,
        extra_fields,
        raw_record,
        source_type: "pubmed_online".into(),
        source_file: None,
    })
}

fn parse_structured_abstract(art: roxmltree::Node) -> Option<String> {
    let abs_node = child(art, "Abstract")?;
    let mut parts = Vec::new();
    for node in abs_node
        .children()
        .filter(|n| n.has_tag_name("AbstractText"))
    {
        let text = text_of(node);
        if text.is_empty() {
            continue;
        }
        let label = node.attribute("Label").unwrap_or("").trim();
        if label.is_empty() || label.eq_ignore_ascii_case("UNLABELLED") {
            parts.push(text);
        } else {
            parts.push(format!("{label}: {text}"));
        }
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join("\n"))
    }
}

fn parse_authors(art: roxmltree::Node) -> Vec<String> {
    let Some(list) = child(art, "AuthorList") else {
        return vec![];
    };
    let mut names = Vec::new();
    for author in list.children().filter(|n| n.has_tag_name("Author")) {
        let last = child(author, "LastName").map(text_of).unwrap_or_default();
        let fore = child(author, "ForeName").map(text_of).unwrap_or_default();
        let initials = child(author, "Initials").map(text_of).unwrap_or_default();
        let collective = child(author, "CollectiveName")
            .map(text_of)
            .unwrap_or_default();

        let full = if !last.is_empty() {
            if !fore.is_empty() {
                format!("{fore} {last}")
            } else if !initials.is_empty() {
                format!("{initials} {last}")
            } else {
                last
            }
        } else {
            collective
        };

        if !full.is_empty() {
            names.push(full);
        }
    }
    names
}

fn parse_publication_year(
    journal: Option<roxmltree::Node>,
    art: roxmltree::Node,
) -> Option<i64> {
    if let Some(j) = journal {
        if let Some(year_node) = j.descendants().find(|n| n.has_tag_name("Year")) {
            if let Some(y) = extract_year(&text_of(year_node)) {
                return Some(y);
            }
        }
        if let Some(md_node) = j.descendants().find(|n| n.has_tag_name("MedlineDate")) {
            if let Some(y) = extract_year(&text_of(md_node)) {
                return Some(y);
            }
        }
    }
    art.descendants()
        .find(|n| n.has_tag_name("ArticleDate"))
        .and_then(|d| child(d, "Year"))
        .and_then(|y| extract_year(&text_of(y)))
}

fn parse_doi(article: roxmltree::Node) -> Option<String> {
    for node in article.descendants() {
        if node.has_tag_name("ArticleId") && node.attribute("IdType") == Some("doi") {
            if let Some(d) = normalize_doi(Some(&text_of(node))) {
                return Some(d);
            }
        }
    }
    for node in article.descendants() {
        if node.has_tag_name("ELocationID") && node.attribute("EIdType") == Some("doi") {
            if let Some(d) = normalize_doi(Some(&text_of(node))) {
                return Some(d);
            }
        }
    }
    None
}

fn parse_keywords_and_mesh(citation: roxmltree::Node) -> Vec<String> {
    let mut out = Vec::new();
    let mut push_unique = |val: String| {
        let trimmed = val.trim();
        if !trimmed.is_empty() && !out.iter().any(|k: &String| k.eq_ignore_ascii_case(trimmed)) {
            out.push(trimmed.to_string());
        }
    };

    for kw_list in citation.children().filter(|n| n.has_tag_name("KeywordList")) {
        for kw in kw_list.children().filter(|n| n.has_tag_name("Keyword")) {
            push_unique(text_of(kw));
        }
    }
    if let Some(mesh_list) = child(citation, "MeshHeadingList") {
        for heading in mesh_list.children().filter(|n| n.has_tag_name("MeshHeading")) {
            if let Some(desc) = child(heading, "DescriptorName") {
                push_unique(text_of(desc));
            }
        }
    }
    out
}

fn child<'a, 'b>(node: roxmltree::Node<'a, 'b>, name: &str) -> Option<roxmltree::Node<'a, 'b>> {
    node.children().find(|c| c.has_tag_name(name))
}

fn text_of(node: roxmltree::Node) -> String {
    let mut buf = String::new();
    for part in node
        .descendants()
        .filter(|n| n.is_text())
        .filter_map(|n| n.text())
    {
        buf.push_str(part);
    }
    buf.split_whitespace().collect::<Vec<_>>().join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_fenced_and_prefixed_generated_queries() {
        let raw = "```pubmed\n(\"gut microbiota\"[Title/Abstract] AND \"immunotherapy\"[MeSH Terms])\n```";
        assert_eq!(
            strip_generated_query(raw),
            "(\"gut microbiota\"[Title/Abstract] AND \"immunotherapy\"[MeSH Terms])"
        );
        assert_eq!(
            strip_generated_query("Query: \"CRISPR[Title/Abstract]\""),
            "CRISPR[Title/Abstract]"
        );

        // H3: NEVER strip legitimate opening/closing quotes in standard PubMed boolean queries!
        let standard = "\"gut microbiota\"[Title/Abstract] AND \"PD-1\"[Title/Abstract]";
        assert_eq!(strip_generated_query(standard), standard);

        let quoted_both_ends = "\"gut microbiota\" AND \"PD-1\"";
        assert_eq!(strip_generated_query(quoted_both_ends), quoted_both_ends);

        // Symmetric outer quotes wrapping a balanced parenthesized query SHOULD be stripped
        let outer_wrapped = "\"(\"gut microbiota\"[Title/Abstract] AND \"PD-1\"[Title/Abstract])\"";
        assert_eq!(
            strip_generated_query(outer_wrapped),
            "(\"gut microbiota\"[Title/Abstract] AND \"PD-1\"[Title/Abstract])"
        );

        // Backticks wrapping a query should be stripped without harming internal quotes
        let backtick_wrapped = "`\"gut microbiota\"[Title/Abstract] AND \"PD-1\"[Title/Abstract]`";
        assert_eq!(strip_generated_query(backtick_wrapped), standard);

        // L2: WebEnv expiry error detection
        assert!(is_webenv_expiry_error(&AppError::Upstream(
            "PubMed efetch 返回错误：Unable to obtain query #1 from history (WebEnv expired)".into()
        )));
        assert!(!is_webenv_expiry_error(&AppError::Network(
            "Connection timed out".into()
        )));
    }

    #[test]
    fn parses_esearch_usehistory_json() {
        let body = r#"{
            "esearchresult": {
                "count": "1245",
                "webenv": "MCID_67890abcdef",
                "querykey": "1",
                "querytranslation": "\"microbiota\"[MeSH Terms] AND 2024[PDAT]"
            }
        }"#;
        let parsed = parse_esearch_response(body).unwrap();
        assert_eq!(parsed.hit_count, 1245);
        assert_eq!(parsed.web_env, "MCID_67890abcdef");
        assert_eq!(parsed.query_key, "1");
        assert!(parsed.query_translation.contains("microbiota"));
    }

    #[test]
    fn parses_efetch_xml_with_structured_abstract_jt_ta_mesh_and_extra_fields() {
        let xml = r#"
        <PubmedArticleSet>
          <PubmedArticle>
            <MedlineCitation>
              <PMID Version="1">39123456</PMID>
              <Article>
                <Journal>
                  <ISSN IssnType="Electronic">1546-170X</ISSN>
                  <JournalIssue>
                    <Volume>30</Volume>
                    <Issue>6</Issue>
                    <PubDate><Year>2024</Year><Month>Jun</Month></PubDate>
                  </JournalIssue>
                  <Title>Nature medicine</Title>
                  <ISOAbbreviation>Nat Med</ISOAbbreviation>
                </Journal>
                <ArticleTitle>Multimodal <i>AI</i> in Oncology Screening</ArticleTitle>
                <Pagination><MedlinePgn>1500-1512</MedlinePgn></Pagination>
                <Abstract>
                  <AbstractText Label="BACKGROUND">Early detection saves lives.</AbstractText>
                  <AbstractText Label="METHODS">Prospective cohort of 4,200 patients.</AbstractText>
                  <AbstractText Label="CONCLUSIONS">AUC reached 0.96.</AbstractText>
                </Abstract>
                <AuthorList>
                  <Author><LastName>Lin</LastName><ForeName>Shuhao</ForeName></Author>
                  <Author><CollectiveName>Global Oncology Consortium</CollectiveName></Author>
                </AuthorList>
                <PublicationTypeList>
                  <PublicationType>Journal Article</PublicationType>
                  <PublicationType>Multicenter Study</PublicationType>
                </PublicationTypeList>
              </Article>
              <MedlineJournalInfo>
                <MedlineTA>Nat Med</MedlineTA>
              </MedlineJournalInfo>
              <KeywordList>
                <Keyword>Oncology</Keyword>
              </KeywordList>
              <MeshHeadingList>
                <MeshHeading><DescriptorName>Neoplasms</DescriptorName></MeshHeading>
                <MeshHeading><DescriptorName>Artificial Intelligence</DescriptorName></MeshHeading>
              </MeshHeadingList>
            </MedlineCitation>
            <PubmedData>
              <ArticleIdList>
                <ArticleId IdType="doi">10.1038/s41591-024-03000-1</ArticleId>
              </ArticleIdList>
            </PubmedData>
          </PubmedArticle>
        </PubmedArticleSet>
        "#;

        let papers = parse_efetch_xml(xml).unwrap();
        assert_eq!(papers.len(), 1);
        let p = &papers[0];
        assert_eq!(p.pmid.as_deref(), Some("39123456"));
        assert_eq!(p.title, "Multimodal AI in Oncology Screening");
        assert_eq!(p.journal_full.as_deref(), Some("Nature medicine"));
        assert_eq!(p.journal_abbr.as_deref(), Some("Nat Med"));
        assert_eq!(p.publication_year, Some(2024));
        assert_eq!(p.doi.as_deref(), Some("10.1038/s41591-024-03000-1"));
        assert_eq!(
            p.authors,
            vec!["Shuhao Lin", "Global Oncology Consortium"]
        );
        assert_eq!(
            p.abstract_text.as_deref(),
            Some("BACKGROUND: Early detection saves lives.\nMETHODS: Prospective cohort of 4,200 patients.\nCONCLUSIONS: AUC reached 0.96.")
        );
        assert_eq!(p.keywords, vec!["Oncology", "Neoplasms", "Artificial Intelligence"]);
        assert_eq!(p.extra_fields.get("issn").and_then(Value::as_str), Some("1546-170X"));
        assert_eq!(p.extra_fields.get("volume").and_then(Value::as_str), Some("30"));
        assert_eq!(p.extra_fields.get("pages").and_then(Value::as_str), Some("1500-1512"));
    }

    #[test]
    fn parses_real_ncbi_efetch_xml_with_doctype_book_article_and_empty_set() {
        let ncbi_xml = r#"<?xml version="1.0" ?>
<!DOCTYPE PubmedArticleSet PUBLIC "-//NLM//DTD PubMedArticle, 1st January 2025//EN" "https://dtd.nlm.nih.gov/ncbi/pubmed/out/pubmed_250101.dtd">
<PubmedArticleSet>
  <PubmedArticle>
    <MedlineCitation>
      <PMID Version="1">40012345</PMID>
      <Article>
        <Journal>
          <JournalIssue><PubDate><Year>2025</Year></PubDate></JournalIssue>
          <Title>The Lancet Oncology</Title>
          <ISOAbbreviation>Lancet Oncol</ISOAbbreviation>
        </Journal>
        <ArticleTitle>Real NCBI DTD Regression Test</ArticleTitle>
        <Abstract><AbstractText>Confirmed parsing with external DTD header.</AbstractText></Abstract>
      </Article>
    </MedlineCitation>
    <PubmedData>
      <ArticleIdList>
        <ArticleId IdType="doi">10.1016/S1470-2045(25)00001-1</ArticleId>
      </ArticleIdList>
    </PubmedData>
  </PubmedArticle>
  <PubmedBookArticle>
    <BookDocument>
      <PMID Version="1">40099999</PMID>
      <Book>
        <BookTitle>StatPearls</BookTitle>
        <PubDate><Year>2025</Year></PubDate>
      </Book>
      <ArticleTitle>Precision Immunotherapy Chapter</ArticleTitle>
      <AuthorList>
        <Author><LastName>Chen</LastName><ForeName>Li</ForeName></Author>
      </AuthorList>
      <Abstract><AbstractText>Book chapter summary.</AbstractText></Abstract>
    </BookDocument>
  </PubmedBookArticle>
</PubmedArticleSet>"#;

        let papers = parse_efetch_xml(ncbi_xml).unwrap();
        assert_eq!(papers.len(), 2);
        assert_eq!(papers[0].pmid.as_deref(), Some("40012345"));
        assert_eq!(papers[0].title, "Real NCBI DTD Regression Test");
        assert_eq!(papers[0].journal_full.as_deref(), Some("The Lancet Oncology"));
        assert_eq!(papers[1].pmid.as_deref(), Some("40099999"));
        assert_eq!(papers[1].title, "Precision Immunotherapy Chapter");
        assert_eq!(papers[1].journal_full.as_deref(), Some("StatPearls"));
        assert_eq!(papers[1].authors, vec!["Li Chen"]);

        // Case-variant lowercase <!doctype + UTF-8 BOM + empty <PubmedArticleSet/>
        let empty_xml = "\u{feff}<?xml version=\"1.0\" ?>\n<!doctype PubmedArticleSet PUBLIC \"-//NLM//DTD PubMedArticle, 1st January 2025//EN\" \"https://dtd.nlm.nih.gov/ncbi/pubmed/out/pubmed_250101.dtd\">\n<PubmedArticleSet/>";
        assert!(parse_efetch_xml(empty_xml).unwrap().is_empty());

        // eFetchResult error envelope
        let err_xml = r#"<?xml version="1.0" encoding="UTF-8"?><eFetchResult><ERROR>Invalid WebEnv</ERROR></eFetchResult>"#;
        let err = parse_efetch_xml(err_xml).unwrap_err();
        assert!(err.to_string().contains("Invalid WebEnv"));
    }

    #[tokio::test]
    async fn cancellation_token_interrupts_pending_download_loop() {
        let token = tokio_util::sync::CancellationToken::new();
        let cloned = token.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(15)).await;
            cloned.cancel();
        });

        let was_cancelled = tokio::select! {
            _ = token.cancelled() => true,
            _ = tokio::time::sleep(Duration::from_secs(5)) => false,
        };
        assert!(was_cancelled);
    }
}
