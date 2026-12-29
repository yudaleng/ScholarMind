use std::collections::HashMap;

use crate::models::{ModelPricing, ProviderPresetInfo};

pub fn builtin_presets() -> Vec<ProviderPresetInfo> {
    vec![
        ProviderPresetInfo {
            id: "siliconflow".into(),
            name: "硅基流动 (SiliconFlow)".into(),
            default_base_url: "https://api.siliconflow.cn/v1".into(),
            requires_api_key: true,
            supports_models_api: true,
            docs_url: "https://cloud.siliconflow.cn/account/ak".into(),
            description: "国内高速直连，提供多款免费开源模型与主流 DeepSeek / Qwen / GLM 模型。".into(),
            default_model_hint: "Qwen/Qwen2.5-7B-Instruct".into(),
        },
        ProviderPresetInfo {
            id: "deepseek".into(),
            name: "DeepSeek 官方".into(),
            default_base_url: "https://api.deepseek.com/v1".into(),
            requires_api_key: true,
            supports_models_api: true,
            docs_url: "https://platform.deepseek.com/api_keys".into(),
            description: "高性价比通用推理与科研摘要提取，支持 deepseek-chat / deepseek-reasoner。".into(),
            default_model_hint: "deepseek-chat".into(),
        },
        ProviderPresetInfo {
            id: "openai".into(),
            name: "OpenAI".into(),
            default_base_url: "https://api.openai.com/v1".into(),
            requires_api_key: true,
            supports_models_api: true,
            docs_url: "https://platform.openai.com/api-keys".into(),
            description: "标准 OpenAI 接口，支持 GPT-4o / GPT-4.1 / o-series 等模型。".into(),
            default_model_hint: "gpt-4.1-mini".into(),
        },
        ProviderPresetInfo {
            id: "openrouter".into(),
            name: "OpenRouter".into(),
            default_base_url: "https://openrouter.ai/api/v1".into(),
            requires_api_key: true,
            supports_models_api: true,
            docs_url: "https://openrouter.ai/keys".into(),
            description: "单一密钥聚合 Claude / Gemini / OpenAI / DeepSeek / Llama 等全球模型。".into(),
            default_model_hint: "google/gemini-2.5-flash".into(),
        },
        ProviderPresetInfo {
            id: "dashscope".into(),
            name: "阿里云百炼 / 通义 (DashScope)".into(),
            default_base_url: "https://dashscope.aliyuncs.com/compatible-mode/v1".into(),
            requires_api_key: true,
            supports_models_api: true,
            docs_url: "https://bailian.console.aliyun.com/".into(),
            description: "通义千问全系列官方 OpenAI 兼容端点，中文科研文本理解出色。".into(),
            default_model_hint: "qwen-plus".into(),
        },
        ProviderPresetInfo {
            id: "zhipu".into(),
            name: "智谱 AI (BigModel)".into(),
            default_base_url: "https://open.bigmodel.cn/api/paas/v4".into(),
            requires_api_key: true,
            supports_models_api: true,
            docs_url: "https://open.bigmodel.cn/usercenter/apikeys".into(),
            description: "GLM 系列大模型官方接口，提供免费 Flash 模型及高阶长上下文模型。".into(),
            default_model_hint: "glm-4-flash".into(),
        },
        ProviderPresetInfo {
            id: "moonshot".into(),
            name: "Moonshot Kimi".into(),
            default_base_url: "https://api.moonshot.cn/v1".into(),
            requires_api_key: true,
            supports_models_api: true,
            docs_url: "https://platform.moonshot.cn/console/api-keys".into(),
            description: "擅长中文长文本归纳与结构化抽取的 Kimi 官方接口。".into(),
            default_model_hint: "moonshot-v1-8k".into(),
        },
        ProviderPresetInfo {
            id: "ollama".into(),
            name: "Ollama 本地模型".into(),
            default_base_url: "http://127.0.0.1:11434/v1".into(),
            requires_api_key: false,
            supports_models_api: true,
            docs_url: "https://ollama.com/library".into(),
            description: "本地离线运行开源大模型，仅监听本机回环地址，无需 API Key。".into(),
            default_model_hint: "qwen2.5:7b".into(),
        },
        ProviderPresetInfo {
            id: "custom".into(),
            name: "自定义 OpenAI 兼容".into(),
            default_base_url: "".into(),
            requires_api_key: true,
            supports_models_api: true,
            docs_url: "".into(),
            description: "接入任何遵循 OpenAI Chat Completions 规范的自建网关、vLLM 或企业代理。".into(),
            default_model_hint: "".into(),
        },
    ]
}

pub fn preset_requires_api_key(preset: &str, base_url: &str) -> bool {
    if preset == "ollama" {
        return false;
    }
    if let Ok(url) = reqwest::Url::parse(base_url) {
        if let Some(host) = url.host_str() {
            if is_loopback_host(host) {
                return false;
            }
        }
    }
    true
}

pub fn is_loopback_host(host: &str) -> bool {
    matches!(host, "localhost" | "127.0.0.1" | "::1" | "[::1]")
}

/// SiliconFlow reference pricing table (CNY per 1M tokens).
/// Kept aligned with https://siliconflow.cn/pricing.
pub fn siliconflow_reference_pricing() -> HashMap<String, ModelPricing> {
    let mut map = HashMap::new();

    // DeepSeek
    map.insert("deepseek-ai/deepseek-v4-pro".into(), ModelPricing::cny(3.00, 6.00));
    map.insert("deepseek-ai/deepseek-v4-flash".into(), ModelPricing::cny(1.00, 2.00));
    map.insert("deepseek-ai/deepseek-v3.2".into(), ModelPricing::cny(2.00, 3.00));
    map.insert("pro/deepseek-ai/deepseek-v3.2".into(), ModelPricing::cny(2.00, 3.00));
    map.insert("deepseek-ai/deepseek-v3.1-terminus".into(), ModelPricing::cny(4.00, 12.00));
    map.insert("pro/deepseek-ai/deepseek-v3.1-terminus".into(), ModelPricing::cny(4.00, 12.00));
    map.insert("deepseek-ai/deepseek-r1".into(), ModelPricing::cny(4.00, 16.00));
    map.insert("pro/deepseek-ai/deepseek-r1".into(), ModelPricing::cny(4.00, 16.00));
    map.insert("deepseek-ai/deepseek-v3".into(), ModelPricing::cny(2.00, 3.00));
    map.insert("pro/deepseek-ai/deepseek-v3".into(), ModelPricing::cny(2.00, 3.00));
    map.insert("deepseek-ai/deepseek-r1-0528-qwen3-8b".into(), ModelPricing::cny(1.00, 4.00));

    // Kimi / Moonshot
    map.insert("pro/moonshotai/kimi-k2.6".into(), ModelPricing::cny(6.50, 27.00));
    map.insert("pro/moonshotai/kimi-k2.5".into(), ModelPricing::cny(4.00, 21.00));

    // Z-ai / GLM
    map.insert("pro/zai-org/glm-5.1".into(), ModelPricing::cny(6.00, 24.00));
    map.insert("pro/zai-org/glm-5".into(), ModelPricing::cny(4.00, 18.00));
    map.insert("pro/zai-org/glm-4.7".into(), ModelPricing::cny(2.00, 8.00));
    map.insert("zai-org/glm-4.5-air".into(), ModelPricing::cny(1.00, 6.00));
    map.insert("thudm/glm-4-32b-0414".into(), ModelPricing::cny(1.89, 1.89));
    map.insert("thudm/glm-z1-9b-0414".into(), ModelPricing::free_cny());
    map.insert("thudm/glm-4-9b-0414".into(), ModelPricing::free_cny());

    // MiniMax
    map.insert("minimaxai/minimax-m2.5".into(), ModelPricing::cny(2.10, 8.40));
    map.insert("pro/minimaxai/minimax-m2.5".into(), ModelPricing::cny(2.10, 8.40));

    // Qwen3.6
    map.insert("qwen/qwen3.6-35b-a3b".into(), ModelPricing::cny(0.40, 3.20));
    map.insert("qwen/qwen3.6-27b".into(), ModelPricing::cny(0.60, 4.80));

    // Qwen3.5
    map.insert("qwen/qwen3.5-397b-a17b".into(), ModelPricing::cny(1.20, 7.20));
    map.insert("qwen/qwen3.5-122b-a10b".into(), ModelPricing::cny(0.80, 6.40));
    map.insert("qwen/qwen3.5-35b-a3b".into(), ModelPricing::cny(0.40, 3.20));
    map.insert("qwen/qwen3.5-27b".into(), ModelPricing::cny(0.60, 4.80));
    map.insert("qwen/qwen3.5-9b".into(), ModelPricing::cny(0.40, 1.60));
    map.insert("qwen/qwen3.5-4b".into(), ModelPricing::free_cny());

    // Qwen3
    map.insert("qwen/qwen3-32b".into(), ModelPricing::cny(0.70, 2.80));
    map.insert("qwen/qwen3-14b".into(), ModelPricing::cny(0.50, 2.00));
    map.insert("qwen/qwen3-8b".into(), ModelPricing::free_cny());
    map.insert("qwen/qwen3-30b-a3b-instruct-2507".into(), ModelPricing::cny(0.40, 3.20));
    map.insert("qwen/qwen3-coder-30b-a3b-instruct".into(), ModelPricing::cny(0.40, 3.20));

    // Qwen2.5
    map.insert("qwen/qwen2.5-72b-instruct-128k".into(), ModelPricing::cny(4.00, 4.00));
    map.insert("qwen/qwen2.5-72b-instruct".into(), ModelPricing::cny(4.00, 4.00));
    map.insert("qwen/qwen2.5-32b-instruct".into(), ModelPricing::cny(3.50, 3.50));
    map.insert("qwen/qwen2.5-14b-instruct".into(), ModelPricing::cny(1.70, 1.70));
    map.insert("qwen/qwen2.5-7b-instruct".into(), ModelPricing::free_cny());
    map.insert("pro/qwen/qwen2.5-7b-instruct".into(), ModelPricing::free_cny());

    // Stepfun / Ling / Hunyuan / ByteDance
    map.insert("stepfun-ai/step-3.5-flash".into(), ModelPricing::cny(0.70, 2.10));
    map.insert("inclusionai/ling-flash-2.0".into(), ModelPricing::cny(1.00, 4.00));
    map.insert("inclusionai/ling-mini-2.0".into(), ModelPricing::cny(0.50, 2.00));
    map.insert("tencent/hunyuan-a13b-instruct".into(), ModelPricing::cny(1.00, 4.00));
    map.insert("tencent/hunyuan-mt-7b".into(), ModelPricing::free_cny());
    map.insert("bytedance-seed/seed-oss-36b-instruct".into(), ModelPricing::cny(1.50, 4.00));

    map
}

pub fn lookup_siliconflow_pricing(model_id: &str) -> Option<ModelPricing> {
    let normalized = model_id.trim().to_ascii_lowercase();
    let table = siliconflow_reference_pricing();
    if let Some(exact) = table.get(&normalized) {
        return Some(exact.clone());
    }
    if let Some(stripped) = normalized.strip_prefix("pro/") {
        if let Some(found) = table.get(stripped) {
            return Some(found.clone());
        }
    }
    None
}

pub fn is_free_model(preset: &str, model_id: &str, pricing: Option<&ModelPricing>) -> bool {
    if let Some(p) = pricing {
        if p.is_free {
            return true;
        }
    }
    let lower = model_id.trim().to_ascii_lowercase();
    if lower.ends_with(":free") {
        return true;
    }
    if preset == "siliconflow" {
        if let Some(p) = lookup_siliconflow_pricing(&lower) {
            return p.is_free;
        }
        return matches!(
            lower.as_str(),
            "qwen/qwen2.5-7b-instruct"
                | "pro/qwen/qwen2.5-7b-instruct"
                | "qwen/qwen3-8b"
                | "qwen/qwen3.5-4b"
                | "thudm/glm-4-9b-0414"
                | "thudm/glm-z1-9b-0414"
                | "tencent/hunyuan-mt-7b"
                | "internlm/internlm2_5-7b-chat"
        );
    }
    if preset == "zhipu" && lower.contains("flash") {
        return lower == "glm-4-flash" || lower == "glm-4-flash-250414";
    }
    false
}
