use serde_json::{json, Map, Value};

/// Exact normalized IDs of known hybrid-thinking models where `enable_thinking: false`
/// should be injected on platforms that support that extension (SiliconFlow / DashScope).
const EXACT_THINKING_MODELS: &[&str] = &[
    "pro/zai-org/glm-5",
    "pro/zai-org/glm-5.1",
    "pro/zai-org/glm-4.7",
    "zai-org/glm-5",
    "zai-org/glm-5.1",
    "zai-org/glm-4.7",
    "zai-org/glm-4.6",
    "zai-org/glm-4.5v",
    "zai-org/glm-4.5",
    "zai-org/glm-4.5-air",
    "deepseek-ai/deepseek-v3.2",
    "pro/deepseek-ai/deepseek-v3.2",
    "deepseek-ai/deepseek-v3.1-terminus",
    "pro/deepseek-ai/deepseek-v3.1-terminus",
    "qwen/qwen3-8b",
    "qwen/qwen3-14b",
    "qwen/qwen3-32b",
    "qwen/qwen3-30b-a3b",
    "qwen/qwen3.5-397b-a17b",
    "qwen/qwen3.5-122b-a10b",
    "qwen/qwen3.5-35b-a3b",
    "qwen/qwen3.5-27b",
    "qwen/qwen3.5-9b",
    "qwen/qwen3.5-4b",
    "qwen/qwen3.6-35b-a3b",
    "qwen/qwen3.6-27b",
    "tencent/hunyuan-a13b-instruct",
];

const THINKING_FAMILY_PATTERNS: &[&str] = &[
    "qwen3-",
    "qwen3.5-",
    "qwen3.6-",
    "deepseek-v3.1",
    "deepseek-v3.2",
    "glm-4.5",
    "glm-4.6",
    "glm-4.7",
    "glm-5",
    "hunyuan-a13b",
];

const NON_THINKING_EXCLUSIONS: &[&str] = &["qwen3-coder", "qwen3-embedding", "qwen3-reranker"];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LlmRequestKind {
    Ping,
    QueryGen,
    Batch { include_translation: bool },
}

fn normalized_host(base_url: &str) -> Option<String> {
    reqwest::Url::parse(base_url.trim())
        .ok()
        .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()))
}

fn host_matches_domain(host: &str, domain: &str) -> bool {
    host == domain || host.ends_with(&format!(".{domain}"))
}

/// Returns `true` if the target endpoint is DeepSeek's official API
/// (`preset == "deepseek"` or `base_url` host is `*.deepseek.com`).
pub fn is_deepseek_official_endpoint(preset: &str, base_url: &str) -> bool {
    if preset.trim().eq_ignore_ascii_case("deepseek") {
        return true;
    }
    normalized_host(base_url)
        .map(|h| host_matches_domain(&h, "deepseek.com"))
        .unwrap_or(false)
}

/// Returns `true` if the target endpoint is OpenAI's official API
/// (`preset == "openai"` or `base_url` host is `api.openai.com`).
pub fn is_openai_official_endpoint(preset: &str, base_url: &str) -> bool {
    if preset.trim().eq_ignore_ascii_case("openai") {
        return true;
    }
    normalized_host(base_url)
        .map(|h| host_matches_domain(&h, "openai.com"))
        .unwrap_or(false)
}

/// Returns `true` ONLY for platforms verified to accept the top-level
/// `enable_thinking: false` extension field (SiliconFlow and Alibaba DashScope).
/// DeepSeek official API, OpenAI, OpenRouter, Zhipu, Moonshot, Ollama, and generic
/// custom gateways MUST NOT receive `enable_thinking` blindly.
pub fn supports_enable_thinking(preset: &str, base_url: &str) -> bool {
    let p = preset.trim().to_ascii_lowercase();
    if let Some(host) = normalized_host(base_url) {
        // Never mis-send to known incompatible official hosts even if preset was misconfigured
        if host_matches_domain(&host, "deepseek.com")
            || host_matches_domain(&host, "openai.com")
            || host_matches_domain(&host, "openrouter.ai")
            || host_matches_domain(&host, "bigmodel.cn")
            || host_matches_domain(&host, "moonshot.cn")
            || host_matches_domain(&host, "moonshot.ai")
        {
            return false;
        }
        if host_matches_domain(&host, "siliconflow.cn")
            || host_matches_domain(&host, "siliconflow.com")
            || host_matches_domain(&host, "dashscope.aliyuncs.com")
            || host_matches_domain(&host, "dashscope-intl.aliyuncs.com")
        {
            return true;
        }
    }
    matches!(p.as_str(), "siliconflow" | "dashscope")
}

/// Recognizes hybrid-thinking model families that support `enable_thinking: false`
/// on compatible platforms (e.g., Qwen3 / Qwen3.5, DeepSeek-V3.1 / V3.2, GLM-4.5~5).
pub fn is_thinking_model(model_id: &str) -> bool {
    let normalized = model_id.trim().to_ascii_lowercase();
    if normalized.is_empty() {
        return false;
    }

    if EXACT_THINKING_MODELS.contains(&normalized.as_str()) {
        return true;
    }

    if NON_THINKING_EXCLUSIONS
        .iter()
        .any(|excl| normalized.contains(excl))
    {
        return false;
    }

    let leaf = normalized.rsplit('/').next().unwrap_or(&normalized);
    THINKING_FAMILY_PATTERNS
        .iter()
        .any(|pattern| leaf.contains(pattern))
}

/// Recognizes OpenAI o-series reasoning models (`o1`, `o3`, `o4-mini`, etc.)
/// which require `max_completion_tokens` and reject `temperature != 1`.
pub fn is_openai_o_series_model(model_id: &str) -> bool {
    let normalized = model_id.trim().to_ascii_lowercase();
    let leaf = normalized.rsplit('/').next().unwrap_or(&normalized);
    matches!(leaf, "o1" | "o3" | "o4")
        || leaf.starts_with("o1-")
        || leaf.starts_with("o3-")
        || leaf.starts_with("o4-")
}

/// Recognizes always-on reasoning models (such as DeepSeek's `deepseek-reasoner`,
/// `deepseek-r1`, `qwq`, OpenAI `o1`/`o3`/`o4-mini`, `glm-z1`, `*-thinking`) where:
/// 1) `reasoning_content` shares the output token budget with `content`, so small
///    `max_tokens` values (like 16 or 600) starve the final answer;
/// 2) `temperature` is unsupported or rejected.
pub fn is_reasoning_only_model(model_id: &str) -> bool {
    let normalized = model_id.trim().to_ascii_lowercase();
    if normalized.is_empty() {
        return false;
    }
    if is_openai_o_series_model(&normalized) {
        return true;
    }
    let leaf = normalized.rsplit('/').next().unwrap_or(&normalized);
    leaf == "deepseek-reasoner"
        || leaf.contains("deepseek-reasoner")
        || leaf.contains("deepseek-r1")
        || leaf.starts_with("qwq")
        || leaf.contains("glm-z1")
        || leaf.ends_with("-reasoner")
        || leaf.ends_with("-thinking")
        || leaf.contains("-thinking-")
}

/// Injects `enable_thinking: false` into a Chat Completions request body ONLY when:
/// 1) `disable_thinking_enabled` is true,
/// 2) the target model belongs to a known hybrid-thinking family, AND
/// 3) the target provider/endpoint supports `enable_thinking` (SiliconFlow / DashScope).
///
/// Returns `true` if the field was injected.
pub fn apply_thinking_protection(
    body: &mut Map<String, Value>,
    preset: &str,
    base_url: &str,
    model_id: &str,
    disable_thinking_enabled: bool,
) -> bool {
    if disable_thinking_enabled
        && supports_enable_thinking(preset, base_url)
        && is_thinking_model(model_id)
    {
        body.insert("enable_thinking".to_string(), Value::Bool(false));
        true
    } else {
        false
    }
}

/// Configures token limits, temperature, stream flag, and optional thinking protection
/// on a Chat Completions payload with provider- and model-aware safety rules.
/// Returns `true` if `enable_thinking: false` was injected.
#[allow(clippy::too_many_arguments)]
pub fn configure_chat_payload(
    payload: &mut Map<String, Value>,
    preset: &str,
    base_url: &str,
    model_id: &str,
    disable_thinking_enabled: bool,
    requested_max_tokens: u32,
    temperature: f64,
    kind: LlmRequestKind,
) -> bool {
    let reasoning_only = is_reasoning_only_model(model_id);
    let deepseek_official = is_deepseek_official_endpoint(preset, base_url);
    let openai_o_series =
        is_openai_official_endpoint(preset, base_url) && is_openai_o_series_model(model_id);

    let effective_max_tokens = if reasoning_only {
        match kind {
            LlmRequestKind::Ping => requested_max_tokens.max(512),
            LlmRequestKind::QueryGen => requested_max_tokens.max(4096),
            LlmRequestKind::Batch {
                include_translation: true,
            } => requested_max_tokens.max(16_384),
            LlmRequestKind::Batch {
                include_translation: false,
            } => requested_max_tokens.max(8_192),
        }
    } else if deepseek_official {
        // DeepSeek official non-reasoning models (e.g. deepseek-chat) cap max_tokens at 8192.
        requested_max_tokens.clamp(1, 8_192)
    } else {
        requested_max_tokens.max(1)
    };

    if openai_o_series {
        payload.insert(
            "max_completion_tokens".into(),
            json!(effective_max_tokens),
        );
    } else {
        payload.insert("max_tokens".into(), json!(effective_max_tokens));
    }

    if !reasoning_only {
        payload.insert("temperature".into(), json!(temperature));
    }

    payload.insert("stream".into(), json!(false));

    apply_thinking_protection(
        payload,
        preset,
        base_url,
        model_id,
        disable_thinking_enabled,
    )
}

/// If a third-party or official OpenAI-compatible endpoint rejects a request with HTTP 400/422
/// specifically because of an unsupported/unknown extended parameter (such as `enable_thinking`,
/// `response_format`, `temperature`, or `max_tokens` vs `max_completion_tokens`), returns a
/// cleaned standard OpenAI payload for a single graceful retry along with whether
/// `enable_thinking` protection remains active.
pub fn sanitize_payload_for_400_retry(
    payload: &Map<String, Value>,
    status_code: u16,
    error_body: &str,
) -> Option<(Map<String, Value>, bool)> {
    if status_code != 400 && status_code != 422 {
        return None;
    }

    let lower = error_body.to_ascii_lowercase();
    let mentions_param_issue = [
        "unknown",
        "unrecognized",
        "unsupported",
        "unexpected",
        "not supported",
        "not allowed",
        "extra_forbidden",
        "extra inputs",
        "invalid parameter",
        "invalid_request_error",
        "invalid field",
        "cannot be used",
        "disallowed",
        "forbid",
        "不支持",
        "未识别",
        "无效参数",
        "未知参数",
    ]
    .iter()
    .any(|kw| lower.contains(kw));

    if !mentions_param_issue {
        return None;
    }

    let mut cleaned = payload.clone();
    let mut changed = false;

    if cleaned.contains_key("enable_thinking")
        && (lower.contains("enable_thinking")
            || lower.contains("thinking")
            || lower.contains("unknown")
            || lower.contains("unrecognized")
            || lower.contains("extra"))
    {
        cleaned.remove("enable_thinking");
        changed = true;
    }

    if cleaned.contains_key("response_format")
        && (lower.contains("response_format") || lower.contains("json_object"))
    {
        cleaned.remove("response_format");
        changed = true;
    }

    if cleaned.contains_key("temperature") && lower.contains("temperature") {
        cleaned.remove("temperature");
        changed = true;
    }

    if let Some(max_tok) = cleaned.get("max_tokens").cloned() {
        if lower.contains("max_completion_tokens") {
            cleaned.remove("max_tokens");
            cleaned.insert("max_completion_tokens".into(), max_tok);
            changed = true;
        }
    }

    if changed {
        let still_protected = cleaned.contains_key("enable_thinking");
        Some((cleaned, still_protected))
    } else {
        None
    }
}

/// Strips inline `<think>...</think>` chain-of-thought blocks that some reasoning
/// models or gateways emit inside `message.content`.
pub fn strip_think_tags(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;

    while let Some(start) = rest.find("<think>") {
        out.push_str(&rest[..start]);
        let after_open = &rest[start + "<think>".len()..];
        if let Some(end) = after_open.find("</think>") {
            rest = &after_open[end + "</think>".len()..];
        } else {
            // Unclosed <think> block — drop trailing thought chain
            rest = "";
            break;
        }
    }
    out.push_str(rest);
    out.trim().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_all_known_thinking_models() {
        let thinking = [
            "Pro/zai-org/GLM-5",
            "Pro/zai-org/GLM-4.7",
            "zai-org/GLM-4.6",
            "zai-org/GLM-4.5V",
            "deepseek-ai/DeepSeek-V3.2",
            "Pro/deepseek-ai/DeepSeek-V3.2",
            "deepseek-ai/DeepSeek-V3.1-Terminus",
            "Qwen/Qwen3-8B",
            "Qwen/Qwen3-14B",
            "Qwen/Qwen3-32B",
            "Qwen/Qwen3-30B-A3B",
            "Qwen/Qwen3.5-397B-A17B",
            "Qwen/Qwen3.5-122B-A10B",
            "Qwen/Qwen3.5-35B-A3B",
            "Qwen/Qwen3.5-27B",
            "Qwen/Qwen3.5-9B",
            "Qwen/Qwen3.5-4B",
            "tencent/Hunyuan-A13B-Instruct",
            "glm-4.5-air",
        ];
        for model in thinking {
            assert!(is_thinking_model(model), "expected thinking model: {model}");
        }
    }

    #[test]
    fn does_not_flag_regular_or_coder_models() {
        let normal = [
            "Qwen/Qwen2.5-7B-Instruct",
            "Qwen/Qwen3-Coder-30B-A3B-Instruct",
            "deepseek-ai/DeepSeek-V3",
            "deepseek-chat",
            "gpt-4.1-mini",
            "THUDM/GLM-4-9B-0414",
            "",
        ];
        for model in normal {
            assert!(!is_thinking_model(model), "unexpected thinking model: {model}");
        }
    }

    #[test]
    fn enable_thinking_is_only_sent_to_compatible_providers_never_deepseek_or_openai() {
        // SiliconFlow and DashScope support enable_thinking
        let mut sf_body = Map::new();
        assert!(apply_thinking_protection(
            &mut sf_body,
            "siliconflow",
            "https://api.siliconflow.cn/v1",
            "deepseek-ai/DeepSeek-V3.2",
            true,
        ));
        assert_eq!(sf_body.get("enable_thinking"), Some(&Value::Bool(false)));

        let mut ds_dashscope = Map::new();
        assert!(apply_thinking_protection(
            &mut ds_dashscope,
            "dashscope",
            "https://dashscope.aliyuncs.com/compatible-mode/v1",
            "qwen3-32b",
            true,
        ));
        assert_eq!(ds_dashscope.get("enable_thinking"), Some(&Value::Bool(false)));

        // Disabled toggle must NOT inject
        let mut disabled_body = Map::new();
        assert!(!apply_thinking_protection(
            &mut disabled_body,
            "siliconflow",
            "https://api.siliconflow.cn/v1",
            "Qwen/Qwen3-32B",
            false,
        ));
        assert!(!disabled_body.contains_key("enable_thinking"));

        // DeepSeek official, OpenAI, OpenRouter, Zhipu, Moonshot, Ollama, Custom MUST NOT get enable_thinking
        let incompatible = [
            ("deepseek", "https://api.deepseek.com/v1", "deepseek-chat"),
            ("deepseek", "https://api.deepseek.com", "deepseek-reasoner"),
            ("deepseek", "https://api.deepseek.com/v1", "deepseek-v3.2"),
            ("custom", "https://api.deepseek.com/v1", "deepseek-v3.2"),
            ("siliconflow", "https://api.deepseek.com/v1", "deepseek-v3.2"),
            ("openai", "https://api.openai.com/v1", "qwen3-32b"),
            ("openrouter", "https://openrouter.ai/api/v1", "deepseek/deepseek-v3.2"),
            ("zhipu", "https://open.bigmodel.cn/api/paas/v4", "glm-4.5"),
            ("moonshot", "https://api.moonshot.cn/v1", "qwen3-32b"),
            ("ollama", "http://127.0.0.1:11434/v1", "qwen3-8b"),
            ("custom", "https://gateway.example.com/v1", "deepseek-v3.2"),
        ];
        for (preset, url, model) in incompatible {
            let mut body = Map::new();
            assert!(
                !apply_thinking_protection(&mut body, preset, url, model, true),
                "must NOT inject enable_thinking for {preset} ({url}) / {model}"
            );
            assert!(!body.contains_key("enable_thinking"));
        }
    }

    #[test]
    fn configures_deepseek_reasoner_and_chat_payloads_safely() {
        // deepseek-reasoner: high max_tokens, NO temperature, NO enable_thinking
        let mut ping_payload = Map::new();
        let protected = configure_chat_payload(
            &mut ping_payload,
            "deepseek",
            "https://api.deepseek.com/v1",
            "deepseek-reasoner",
            true,
            16,
            0.0,
            LlmRequestKind::Ping,
        );
        assert!(!protected);
        assert!(!ping_payload.contains_key("enable_thinking"));
        assert!(!ping_payload.contains_key("temperature"));
        assert_eq!(ping_payload["max_tokens"], json!(512));

        let mut batch_payload = Map::new();
        configure_chat_payload(
            &mut batch_payload,
            "deepseek",
            "https://api.deepseek.com",
            "deepseek-reasoner",
            true,
            4096,
            0.1,
            LlmRequestKind::Batch {
                include_translation: true,
            },
        );
        assert_eq!(batch_payload["max_tokens"], json!(16384));
        assert!(!batch_payload.contains_key("temperature"));

        // deepseek-chat: clamps max_tokens <= 8192, keeps temperature, NO enable_thinking
        let mut chat_payload = Map::new();
        configure_chat_payload(
            &mut chat_payload,
            "deepseek",
            "https://api.deepseek.com/v1",
            "deepseek-chat",
            true,
            12000,
            0.1,
            LlmRequestKind::Batch {
                include_translation: true,
            },
        );
        assert_eq!(chat_payload["max_tokens"], json!(8192));
        assert_eq!(chat_payload["temperature"], json!(0.1));
        assert!(!chat_payload.contains_key("enable_thinking"));

        // OpenAI o3-mini: uses max_completion_tokens and omits temperature
        let mut o3_payload = Map::new();
        configure_chat_payload(
            &mut o3_payload,
            "openai",
            "https://api.openai.com/v1",
            "o3-mini",
            true,
            16,
            0.0,
            LlmRequestKind::Ping,
        );
        assert!(!o3_payload.contains_key("max_tokens"));
        assert_eq!(o3_payload["max_completion_tokens"], json!(512));
        assert!(!o3_payload.contains_key("temperature"));
    }

    #[test]
    fn sanitizes_payload_on_400_unsupported_parameter_error() {
        let mut payload = Map::new();
        payload.insert("model".into(), json!("custom-model"));
        payload.insert("enable_thinking".into(), json!(false));
        payload.insert("temperature".into(), json!(0.1));
        payload.insert("max_tokens".into(), json!(1024));

        // Rejecting enable_thinking -> strips enable_thinking
        let (cleaned, protected) = sanitize_payload_for_400_retry(
            &payload,
            400,
            r#"{"error":{"message":"Unrecognized request argument supplied: enable_thinking","type":"invalid_request_error"}}"#,
        )
        .unwrap();
        assert!(!cleaned.contains_key("enable_thinking"));
        assert!(!protected);
        assert!(cleaned.contains_key("temperature"));

        // Rejecting max_tokens in favor of max_completion_tokens + temperature
        let (cleaned2, _) = sanitize_payload_for_400_retry(
            &payload,
            400,
            r#"{"error":{"message":"Unsupported parameter: 'max_tokens' is not supported. Use 'max_completion_tokens' instead. Also 'temperature' is not supported."}}"#,
        )
        .unwrap();
        assert!(!cleaned2.contains_key("max_tokens"));
        assert_eq!(cleaned2["max_completion_tokens"], json!(1024));
        assert!(!cleaned2.contains_key("temperature"));

        // Non-parameter 400 (e.g. model not found) -> returns None (no retry)
        assert!(sanitize_payload_for_400_retry(
            &payload,
            400,
            r#"{"error":{"message":"Model Not Exist","type":"invalid_request_error"}}"#,
        )
        .is_none());

        // HTTP 402 -> returns None
        assert!(sanitize_payload_for_400_retry(
            &payload,
            402,
            r#"{"error":{"message":"Insufficient Balance"}}"#,
        )
        .is_none());
    }

    #[test]
    fn strips_inline_think_tags() {
        let raw = "<think>Let me analyze {some json} carefully</think>\n{\"core_conclusion\": \"Effective\"}";
        assert_eq!(strip_think_tags(raw), "{\"core_conclusion\": \"Effective\"}");
    }
}
