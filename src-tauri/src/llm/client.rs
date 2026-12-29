use std::cmp::Ordering;
use std::collections::HashSet;
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};

use crate::error::{AppError, AppResult};
use crate::llm::presets::{is_free_model, is_loopback_host, lookup_siliconflow_pricing};
use crate::llm::thinking::{
    configure_chat_payload, is_reasoning_only_model, is_thinking_model,
    sanitize_payload_for_400_retry, supports_enable_thinking, LlmRequestKind,
};
use crate::models::{EasyScholarTestResult, FetchModelsResult, PingResult, ProviderModelInfo};

const NON_TEXT_CHAT_PATTERNS: &[&str] = &[
    "embed",
    "rerank",
    "bge-",
    "jina-",
    "bce-",
    "whisper",
    "tts",
    "speech",
    "audio",
    "cosyvoice",
    "sensevoice",
    "stable-diffusion",
    "flux",
    "kolors",
    "janus",
    "sdxl",
    "dall-e",
    "imagen",
    "video",
    "wan2",
    "cogvideo",
    "ltx-",
    "ocr",
    "-vl",
    "_vl",
    "/vl",
    "vision",
    "vl-",
    "4.5v",
    "qvq",
    "moderation",
];

pub fn build_http_client() -> AppResult<reqwest::Client> {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .pool_idle_timeout(Duration::from_secs(60))
        .user_agent(concat!("ScholarMind/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|err| AppError::Internal(format!("初始化 HTTP 客户端失败: {err}")))
}

pub fn normalize_base_url(raw: &str) -> AppResult<String> {
    let mut text = raw.trim().trim_end_matches('/').to_string();
    for suffix in ["/chat/completions", "/models"] {
        if let Some(stripped) = text.strip_suffix(suffix) {
            text = stripped.trim_end_matches('/').to_string();
        }
    }
    while let Some(stripped) = text.strip_suffix("/v1/v1") {
        text = format!("{stripped}/v1");
    }
    if text.is_empty() {
        return Err(AppError::Validation("请先填写接口 Base URL".into()));
    }
    if text.chars().count() > 240 {
        return Err(AppError::Validation("接口 Base URL 过长".into()));
    }
    let parsed = reqwest::Url::parse(&text)
        .map_err(|_| AppError::Validation("接口 Base URL 格式无法识别".into()))?;
    let host = parsed.host_str().unwrap_or("");
    if host.is_empty() {
        return Err(AppError::Validation("接口 Base URL 缺少主机名".into()));
    }
    match parsed.scheme() {
        "https" => {}
        "http" if is_loopback_host(host) => {}
        "http" => {
            return Err(AppError::Validation(
                "非本机地址必须使用 https，仅 localhost / 127.0.0.1 允许使用 http".into(),
            ));
        }
        _ => {
            return Err(AppError::Validation(
                "接口 Base URL 仅支持 https 或本机 http".into(),
            ));
        }
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(AppError::Validation("请勿在接口地址中内嵌账号或密钥".into()));
    }
    if parsed.query().is_some() || parsed.fragment().is_some() {
        return Err(AppError::Validation("接口 Base URL 不应包含查询参数或锚点".into()));
    }

    Ok(parsed.as_str().trim_end_matches('/').to_string())
}

pub fn build_endpoint_url(base_url: &str, path: &str) -> String {
    format!(
        "{}/{}",
        base_url.trim_end_matches('/'),
        path.trim_start_matches('/')
    )
}

pub fn is_text_chat_model(model_id: &str) -> bool {
    let lower = model_id.trim().to_ascii_lowercase();
    if lower.is_empty() || lower.chars().count() > 140 {
        return false;
    }
    !NON_TEXT_CHAT_PATTERNS
        .iter()
        .any(|needle| lower.contains(needle))
}

pub fn parse_and_rank_models(
    preset: &str,
    body: &str,
) -> AppResult<(Vec<ProviderModelInfo>, usize, usize)> {
    parse_and_rank_models_for_endpoint(preset, "", body)
}

pub fn parse_and_rank_models_for_endpoint(
    preset: &str,
    base_url: &str,
    body: &str,
) -> AppResult<(Vec<ProviderModelInfo>, usize, usize)> {
    let root: Value = serde_json::from_str(body)
        .map_err(|_| AppError::Upstream("模型列表响应不是合法的 JSON，请改用手动添加模型 ID".into()))?;

    let items = root
        .get("data")
        .and_then(Value::as_array)
        .or_else(|| root.get("models").and_then(Value::as_array))
        .or_else(|| root.as_array())
        .ok_or_else(|| {
            AppError::Upstream("该接口返回格式不符合 OpenAI /models 规范，请改用手动填写模型 ID".into())
        })?;

    let total_fetched = items.len();
    let mut seen = HashSet::new();
    let mut filtered_out = 0usize;
    let mut models = Vec::new();
    let endpoint_supports_thinking_toggle = supports_enable_thinking(preset, base_url);

    for item in items {
        let raw_id = item
            .get("id")
            .and_then(Value::as_str)
            .or_else(|| item.get("name").and_then(Value::as_str))
            .or_else(|| item.as_str())
            .unwrap_or("")
            .trim();

        if raw_id.is_empty() || !is_text_chat_model(raw_id) {
            filtered_out += 1;
            continue;
        }
        let dedup_key = raw_id.to_ascii_lowercase();
        if !seen.insert(dedup_key) {
            continue;
        }

        let pricing = if preset == "siliconflow" {
            lookup_siliconflow_pricing(raw_id)
        } else {
            None
        };
        let is_free = is_free_model(preset, raw_id, pricing.as_ref());
        let is_thinking = endpoint_supports_thinking_toggle && is_thinking_model(raw_id);

        models.push(ProviderModelInfo {
            id: raw_id.to_string(),
            display_name: raw_id.to_string(),
            is_free,
            is_thinking,
            pricing,
            source: "remote".to_string(),
        });
    }

    models.sort_by(|a, b| compare_models(preset, a, b));
    Ok((models, total_fetched, filtered_out))
}

fn compare_models(preset: &str, a: &ProviderModelInfo, b: &ProviderModelInfo) -> Ordering {
    // Pin free models at the top (especially helpful for SiliconFlow / OpenRouter / Zhipu)
    b.is_free
        .cmp(&a.is_free)
        .then_with(|| {
            if preset == "siliconflow" {
                let a_has_price = a.pricing.is_some();
                let b_has_price = b.pricing.is_some();
                b_has_price.cmp(&a_has_price)
            } else {
                Ordering::Equal
            }
        })
        .then_with(|| a.id.to_ascii_lowercase().cmp(&b.id.to_ascii_lowercase()))
}

pub async fn fetch_models(
    client: &reqwest::Client,
    provider_id: &str,
    preset: &str,
    base_url: &str,
    api_key: Option<&str>,
) -> AppResult<FetchModelsResult> {
    let normalized_base = normalize_base_url(base_url)?;
    let url = build_endpoint_url(&normalized_base, "models");

    let mut request = client
        .get(&url)
        .header("Accept", "application/json")
        .timeout(Duration::from_secs(20));

    if preset == "siliconflow" {
        request = request.query(&[("type", "text"), ("sub_type", "chat")]);
    }
    if let Some(key) = api_key.filter(|k| !k.trim().is_empty()) {
        request = request.bearer_auth(key.trim());
    }

    let response = request.send().await.map_err(|err| {
        if err.is_timeout() {
            AppError::Network("拉取模型列表超时（20s），请检查网络或直接手动添加模型 ID".into())
        } else if err.is_connect() {
            AppError::Network("无法连接到接入商服务器，请核对 Base URL、本机代理或 Ollama 服务状态".into())
        } else {
            AppError::Network(format!("拉取模型列表网络失败：{err}"))
        }
    })?;

    let status = response.status();
    let body = response
        .text()
        .await
        .map_err(|_| AppError::Network("读取模型列表响应体失败".into()))?;

    let masked_key = api_key.unwrap_or("");
    let status_code = status.as_u16();
    if is_quota_or_balance_error(status_code, &body) {
        return Err(AppError::Auth(
            "账户余额不足或配额耗尽（HTTP 402），请前往接入商控制台充值后重试".into(),
        ));
    }
    if status_code == 401 || status_code == 403 {
        return Err(AppError::Auth(
            "API Key 无效或无访问权限（HTTP 401/403），请检查密钥后重试".into(),
        ));
    }
    if status_code == 404 || status_code == 405 {
        return Err(AppError::Upstream(
            "该接入商未开放标准 /models 接口（HTTP 404/405），请在下方直接手动添加模型 ID".into(),
        ));
    }
    if !status.is_success() {
        return Err(AppError::Upstream(format!(
            "拉取模型列表失败（HTTP {}）：{}。您也可以直接手动添加模型 ID。",
            status_code,
            extract_error_message(status_code, &body, masked_key)
        )));
    }

    let (models, total_fetched, filtered_out) =
        parse_and_rank_models_for_endpoint(preset, &normalized_base, &body)?;
    Ok(FetchModelsResult {
        provider_id: provider_id.to_string(),
        models,
        total_fetched,
        filtered_out,
    })
}

pub async fn ping_model(
    client: &reqwest::Client,
    provider_id: &str,
    preset: &str,
    base_url: &str,
    api_key: Option<&str>,
    model_id: &str,
    disable_thinking: bool,
) -> AppResult<PingResult> {
    let model_id = model_id.trim();
    if model_id.is_empty() {
        return Err(AppError::Validation("请先指定要测试的模型 ID".into()));
    }

    let normalized_base = normalize_base_url(base_url)?;
    let url = build_endpoint_url(&normalized_base, "chat/completions");

    let mut payload = Map::new();
    payload.insert("model".into(), json!(model_id));
    payload.insert(
        "messages".into(),
        json!([
            { "role": "user", "content": "Reply with OK only." }
        ]),
    );

    let mut thinking_protected = configure_chat_payload(
        &mut payload,
        preset,
        &normalized_base,
        model_id,
        disable_thinking,
        16,
        0.0,
        LlmRequestKind::Ping,
    );

    let timeout_secs = if is_reasoning_only_model(model_id) {
        45
    } else {
        30
    };
    let key_trimmed = api_key.map(str::trim).filter(|k| !k.is_empty());
    let masked_key = api_key.unwrap_or("");

    let start = Instant::now();
    let mut current_payload = payload;
    let mut retried_clean = false;

    let (status, body) = loop {
        let mut request = client
            .post(&url)
            .header("Accept", "application/json")
            .json(&Value::Object(current_payload.clone()))
            .timeout(Duration::from_secs(timeout_secs));

        if let Some(key) = key_trimmed {
            request = request.bearer_auth(key);
        }

        let response = request.send().await.map_err(|err| {
            if err.is_timeout() {
                AppError::Network(format!(
                    "连通性测试超时（{timeout_secs}s），请检查网络、模型名称或代理配置"
                ))
            } else if err.is_connect() {
                AppError::Network("无法连接到接入商端点，请检查 Base URL 或本地服务是否运行".into())
            } else {
                AppError::Network(format!("连通性测试网络失败：{err}"))
            }
        })?;
        let status = response.status();
        let body = response
            .text()
            .await
            .map_err(|_| AppError::Network("读取连通性测试响应失败".into()))?;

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

    let latency_ms = start.elapsed().as_millis() as u64;
    let status_code = status.as_u16();

    if is_quota_or_balance_error(status_code, &body) {
        return Err(AppError::Auth(format!(
            "账户余额不足或配额耗尽（HTTP {status_code}），请前往接入商控制台充值后重试"
        )));
    }
    if status_code == 401 || status_code == 403 {
        return Err(AppError::Auth(
            "密钥认证失败（HTTP 401/403），请核对 API Key 或模型权限".into(),
        ));
    }
    if status_code == 429 {
        return Err(AppError::Upstream(
            "接口触发限流（HTTP 429），请稍后再试".into(),
        ));
    }
    if !status.is_success() {
        let err_msg = extract_error_message(status_code, &body, masked_key);
        return Err(AppError::Upstream(format!(
            "模型测试返回 HTTP {status_code}：{err_msg}"
        )));
    }

    let parsed: Value = serde_json::from_str(&body)
        .map_err(|_| AppError::Upstream("模型返回了无法解析的非 JSON 响应".into()))?;

    let (content_opt, reasoning_opt, _finish_reason) = extract_choice_text(&parsed);
    let content = content_opt
        .map(|s| s.trim().chars().take(60).collect::<String>())
        .filter(|s| !s.is_empty());
    let reasoning_preview = reasoning_opt
        .map(|s| s.trim().chars().take(60).collect::<String>())
        .filter(|s| !s.is_empty());

    let reply_preview = content.or(reasoning_preview);
    let message = match &reply_preview {
        Some(preview) => format!("连接成功（{latency_ms} ms），模型回复：{preview}"),
        None => format!("连接成功（{latency_ms} ms）"),
    };

    Ok(PingResult {
        provider_id: provider_id.to_string(),
        model_id: model_id.to_string(),
        ok: true,
        latency_ms,
        reply_preview,
        thinking_protected,
        message,
    })
}

pub async fn test_easyscholar_key(
    client: &reqwest::Client,
    secret_key: &str,
) -> AppResult<EasyScholarTestResult> {
    let key = secret_key.trim();
    if key.is_empty() {
        return Err(AppError::Validation("请先填写或保存 EasyScholar Secret Key".into()));
    }

    let sample_journal = "nature";
    let start = Instant::now();
    let response = client
        .get("https://www.easyscholar.cc/open/getPublicationRank")
        .query(&[("secretKey", key), ("publicationName", sample_journal)])
        .header("Accept", "application/json")
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .map_err(|err| {
            if err.is_timeout() {
                AppError::Network("EasyScholar 校验请求超时（20s）".into())
            } else {
                let cleaned = err.without_url().to_string();
                AppError::Network(format!(
                    "无法连接 EasyScholar 服务：{}",
                    safe_snippet(&cleaned, key)
                ))
            }
        })?;

    let latency_ms = start.elapsed().as_millis() as u64;
    let status = response.status();
    let body = response
        .text()
        .await
        .map_err(|_| AppError::Network("读取 EasyScholar 响应体失败".into()))?;

    if !status.is_success() {
        return Err(AppError::Upstream(format!(
            "EasyScholar 返回 HTTP {}：{}",
            status.as_u16(),
            safe_snippet(&body, key)
        )));
    }

    let root: Value = serde_json::from_str(&body)
        .map_err(|_| AppError::Upstream("EasyScholar 响应不是合法 JSON".into()))?;

    let code = root.get("code").and_then(Value::as_i64).unwrap_or(-1);
    if code != 200 {
        let msg = root
            .get("msg")
            .and_then(Value::as_str)
            .or_else(|| root.get("message").and_then(Value::as_str))
            .unwrap_or("EasyScholar Secret Key 校验失败");
        return Err(AppError::Auth(safe_snippet(msg, key)));
    }

    let official = root
        .pointer("/data/officialRank/all")
        .and_then(Value::as_object);
    let rank_summary = official.map(|obj| {
        let mut parts = Vec::new();
        for (k, label) in [
            ("sciif", "IF"),
            ("sci", "JCR"),
            ("sciUp", "中科院"),
            ("sciUpTop", "Top"),
        ] {
            if let Some(val) = obj.get(k).and_then(Value::as_str) {
                if !val.trim().is_empty() {
                    parts.push(format!("{label}: {val}"));
                }
            }
        }
        if parts.is_empty() {
            format!("返回 {} 项官方指标", obj.len())
        } else {
            parts.join(" · ")
        }
    });

    Ok(EasyScholarTestResult {
        ok: true,
        latency_ms,
        sample_journal: "Nature".into(),
        message: format!("EasyScholar Key 校验通过（{latency_ms} ms）"),
        rank_summary,
    })
}

/// Detects insufficient balance / exhausted quota across major providers:
/// - DeepSeek official API: HTTP 402 + `"Insufficient Balance"`
/// - SiliconFlow: code `30001` / `"balance is insufficient"`
/// - OpenAI: `"insufficient_quota"`
/// - OpenRouter: HTTP 402 / `"insufficient credits"`
pub fn is_quota_or_balance_error(status_code: u16, body: &str) -> bool {
    if status_code == 402 {
        return true;
    }
    let lower = body.to_ascii_lowercase();
    lower.contains("30001")
        || lower.contains("insufficient_balance")
        || lower.contains("insufficient balance")
        || lower.contains("balance is insufficient")
        || lower.contains("insufficient_quota")
        || lower.contains("insufficient credits")
        || lower.contains("account balance")
        || lower.contains("payment required")
}

/// Extracts `(content, reasoning_content, finish_reason)` from an OpenAI-compatible
/// Chat Completions JSON response, supporting both string content and structured
/// content-part arrays (`[{"type":"text","text":"..."}]`).
pub fn extract_choice_text(parsed: &Value) -> (Option<String>, Option<String>, Option<String>) {
    let choice = &parsed["choices"][0];
    let message = &choice["message"];

    let content = match &message["content"] {
        Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        }
        Value::Array(parts) => {
            let joined = parts
                .iter()
                .filter_map(|p| {
                    p.get("text")
                        .and_then(Value::as_str)
                        .or_else(|| p.as_str())
                })
                .collect::<Vec<_>>()
                .join("");
            let trimmed = joined.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        }
        _ => None,
    };

    let reasoning = message["reasoning_content"]
        .as_str()
        .or_else(|| message["reasoning"].as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let finish_reason = choice["finish_reason"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    (content, reasoning, finish_reason)
}

pub fn extract_error_message(status_code: u16, body: &str, secret_to_mask: &str) -> String {
    if is_quota_or_balance_error(status_code, body) {
        return "账户余额不足或配额耗尽，请前往接入商控制台充值".into();
    }
    if let Ok(val) = serde_json::from_str::<Value>(body) {
        if let Some(msg) = val.pointer("/error/message").and_then(Value::as_str) {
            let err_code = val
                .pointer("/error/code")
                .and_then(|v| {
                    v.as_str()
                        .map(str::to_string)
                        .or_else(|| v.as_i64().map(|n| n.to_string()))
                })
                .filter(|s| !s.trim().is_empty());
            let err_type = val
                .pointer("/error/type")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let detail = match (err_type, err_code) {
                (Some(t), Some(c)) if t != c && !msg.contains(&c) => format!("{msg} ({t} / {c})"),
                (Some(t), _) if !msg.contains(t) => format!("{msg} ({t})"),
                (None, Some(c)) if !msg.contains(&c) => format!("{msg} ({c})"),
                _ => msg.to_string(),
            };
            return safe_snippet(&detail, secret_to_mask);
        }
        if let Some(msg) = val.get("message").and_then(Value::as_str) {
            return safe_snippet(msg, secret_to_mask);
        }
        if let Some(msg) = val.get("detail").and_then(Value::as_str) {
            return safe_snippet(msg, secret_to_mask);
        }
        if let Some(msg) = val.get("error").and_then(Value::as_str) {
            return safe_snippet(msg, secret_to_mask);
        }
    }
    safe_snippet(body, secret_to_mask)
}

pub fn safe_snippet(text: &str, secret_to_mask: &str) -> String {
    let cleaned = if secret_to_mask.is_empty() {
        text.to_string()
    } else {
        text.replace(secret_to_mask, "•••")
    };
    cleaned.trim().chars().take(200).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_and_validates_base_urls() {
        assert_eq!(
            normalize_base_url("https://api.siliconflow.cn/v1/chat/completions").unwrap(),
            "https://api.siliconflow.cn/v1"
        );
        assert_eq!(
            normalize_base_url("https://api.deepseek.com").unwrap(),
            "https://api.deepseek.com"
        );
        assert_eq!(
            normalize_base_url("https://api.deepseek.com/").unwrap(),
            "https://api.deepseek.com"
        );
        assert_eq!(
            normalize_base_url("https://api.deepseek.com/v1").unwrap(),
            "https://api.deepseek.com/v1"
        );
        assert_eq!(
            normalize_base_url("https://api.deepseek.com/v1/models/").unwrap(),
            "https://api.deepseek.com/v1"
        );
        assert_eq!(
            normalize_base_url("https://api.deepseek.com/v1/v1/chat/completions").unwrap(),
            "https://api.deepseek.com/v1"
        );
        assert_eq!(
            build_endpoint_url("https://api.deepseek.com", "models"),
            "https://api.deepseek.com/models"
        );
        assert_eq!(
            build_endpoint_url("https://api.deepseek.com/v1", "models"),
            "https://api.deepseek.com/v1/models"
        );
        assert_eq!(
            build_endpoint_url("https://api.deepseek.com", "chat/completions"),
            "https://api.deepseek.com/chat/completions"
        );
        assert_eq!(
            build_endpoint_url("https://api.deepseek.com/v1", "chat/completions"),
            "https://api.deepseek.com/v1/chat/completions"
        );
        assert_eq!(
            normalize_base_url("http://127.0.0.1:11434/v1/").unwrap(),
            "http://127.0.0.1:11434/v1"
        );
        assert!(normalize_base_url("http://api.example.com/v1").is_err());
        assert!(normalize_base_url("https://sk-123@api.example.com/v1").is_err());
        assert!(normalize_base_url("https://api.example.com/v1?key=1").is_err());
    }

    #[test]
    fn parses_deepseek_official_models_without_filtering_or_enable_thinking_flag() {
        let deepseek_payload = r#"{
            "object": "list",
            "data": [
                {"id": "deepseek-chat", "object": "model", "owned_by": "deepseek"},
                {"id": "deepseek-reasoner", "object": "model", "owned_by": "deepseek"}
            ]
        }"#;
        let (models, total, filtered) = parse_and_rank_models_for_endpoint(
            "deepseek",
            "https://api.deepseek.com/v1",
            deepseek_payload,
        )
        .unwrap();
        assert_eq!(total, 2);
        assert_eq!(filtered, 0);
        let ids: Vec<&str> = models.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, vec!["deepseek-chat", "deepseek-reasoner"]);
        assert!(models.iter().all(|m| !m.is_thinking));
    }

    #[test]
    fn detects_deepseek_402_insufficient_balance_and_extracts_error_details() {
        let ds_402 = r#"{"error":{"message":"Insufficient Balance","type":"unknown_error","param":null,"code":"invalid_request_error"}}"#;
        assert!(is_quota_or_balance_error(402, ds_402));
        assert!(is_quota_or_balance_error(400, ds_402));
        assert!(is_quota_or_balance_error(402, "{}"));
        assert!(is_quota_or_balance_error(
            403,
            r#"{"code":30001,"message":"Sorry, your account balance is insufficient."}"#
        ));

        let ds_400 = r#"{"error":{"message":"Model Not Exist","type":"invalid_request_error","param":null,"code":"model_not_found"}}"#;
        let msg = extract_error_message(400, ds_400, "sk-secret");
        assert!(msg.contains("Model Not Exist"));
        assert!(msg.contains("invalid_request_error"));
    }

    #[test]
    fn siliconflow_filters_non_text_models_and_pins_free_models_first() {
        let payload = r#"{
            "object": "list",
            "data": [
                {"id": "deepseek-ai/DeepSeek-V3.2"},
                {"id": "Qwen/Qwen2.5-7B-Instruct"},
                {"id": "Qwen/Qwen3-8B"},
                {"id": "Qwen/Qwen2.5-VL-72B-Instruct"},
                {"id": "BAAI/bge-m3"},
                {"id": "BAAI/bge-reranker-v2-m3"},
                {"id": "FunAudioLLM/SenseVoiceSmall"},
                {"id": "black-forest-labs/FLUX.1-schnell"},
                {"id": "PaddlePaddle/PaddleOCR-VL-1.5"},
                {"id": "Pro/zai-org/GLM-5"}
            ]
        }"#;

        let (models, total, filtered) = parse_and_rank_models("siliconflow", payload).unwrap();
        assert_eq!(total, 10);
        assert_eq!(filtered, 6);
        assert_eq!(models.len(), 4);

        // Free models must be pinned at the top
        assert!(models[0].is_free);
        assert!(models[1].is_free);
        assert!(!models[2].is_free);
        assert!(!models[3].is_free);

        let ids: Vec<&str> = models.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(
            ids,
            vec![
                "Qwen/Qwen2.5-7B-Instruct",
                "Qwen/Qwen3-8B",
                "deepseek-ai/DeepSeek-V3.2",
                "Pro/zai-org/GLM-5",
            ]
        );

        // Verify thinking model & pricing enrichment
        assert!(models[1].is_thinking); // Qwen3-8B
        assert!(models[2].is_thinking); // DeepSeek-V3.2
        assert!(models[3].is_thinking); // GLM-5
        assert!(!models[0].is_thinking); // Qwen2.5-7B-Instruct
        assert_eq!(models[2].pricing.as_ref().unwrap().input_per_million, 2.0);
    }

    #[test]
    fn masks_secret_in_error_snippets() {
        let s = safe_snippet("Authorization failed for sk-supersecret-999", "sk-supersecret-999");
        assert!(!s.contains("sk-supersecret-999"));
        assert!(s.contains("•••"));
    }
}
