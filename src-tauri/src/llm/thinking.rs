use serde_json::{Map, Value};

/// Exact normalized IDs of known thinking / hybrid-reasoning models where
/// `enable_thinking: false` should be injected for reliable structured JSON extraction.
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

    // Check trailing segment after org/prefix (e.g. "qwen/qwen3-32b" -> "qwen3-32b")
    let leaf = normalized.rsplit('/').next().unwrap_or(&normalized);
    THINKING_FAMILY_PATTERNS
        .iter()
        .any(|pattern| leaf.contains(pattern))
}

/// Injects `enable_thinking: false` into an OpenAI-compatible Chat Completions request body
/// when protection is enabled and the target model belongs to a known thinking model family.
/// Returns `true` if the field was injected.
pub fn apply_thinking_protection(
    body: &mut Map<String, Value>,
    model_id: &str,
    disable_thinking_enabled: bool,
) -> bool {
    if disable_thinking_enabled && is_thinking_model(model_id) {
        body.insert("enable_thinking".to_string(), Value::Bool(false));
        true
    } else {
        false
    }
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
            "gpt-4.1-mini",
            "THUDM/GLM-4-9B-0414",
            "",
        ];
        for model in normal {
            assert!(!is_thinking_model(model), "unexpected thinking model: {model}");
        }
    }

    #[test]
    fn injects_enable_thinking_false_only_when_configured() {
        let mut body = Map::new();
        assert!(apply_thinking_protection(&mut body, "Qwen/Qwen3-32B", true));
        assert_eq!(body.get("enable_thinking"), Some(&Value::Bool(false)));

        let mut body2 = Map::new();
        assert!(!apply_thinking_protection(&mut body2, "Qwen/Qwen3-32B", false));
        assert!(!body2.contains_key("enable_thinking"));
    }
}
