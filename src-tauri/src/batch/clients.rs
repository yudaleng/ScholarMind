use std::time::Duration;

use async_trait::async_trait;
use serde_json::{json, Map, Value};

use crate::batch::parsing::parse_retry_after_secs;
use crate::llm::client::{
    build_endpoint_url, extract_choice_text, extract_error_message,
    is_quota_or_balance_error as check_quota_or_balance, normalize_base_url,
};
use crate::llm::thinking::{
    configure_chat_payload, sanitize_payload_for_400_retry, LlmRequestKind,
};

#[derive(Debug, Clone)]
pub struct ChatCompletionRequest {
    pub provider_preset: String,
    pub base_url: String,
    pub api_key: Option<String>,
    pub model_id: String,
    pub system_prompt: String,
    pub user_prompt: String,
    pub max_tokens: u32,
    pub include_translation: bool,
    pub timeout_secs: u64,
    pub disable_thinking: bool,
}

#[derive(Debug, Clone)]
pub struct ChatCompletionSuccess {
    pub content: String,
    pub prompt_tokens: u64,
    pub completion_tokens: u64,
    pub thinking_protected: bool,
}

#[derive(Debug, Clone)]
pub enum LlmCallError {
    RateLimited {
        retry_after_secs: Option<u64>,
        message: String,
    },
    Transient {
        status: Option<u16>,
        message: String,
    },
    AuthOrQuota {
        code: String,
        message: String,
    },
    Timeout {
        message: String,
    },
    BadResponse {
        message: String,
    },
}

impl LlmCallError {
    pub fn code(&self) -> &str {
        match self {
            Self::RateLimited { .. } => "HTTP_429",
            Self::Transient { .. } => "TRANSIENT_ERROR",
            Self::AuthOrQuota { code, .. } => code.as_str(),
            Self::Timeout { .. } => "REQUEST_TIMEOUT",
            Self::BadResponse { .. } => "BAD_RESPONSE",
        }
    }

    pub fn message(&self) -> &str {
        match self {
            Self::RateLimited { message, .. }
            | Self::Transient { message, .. }
            | Self::AuthOrQuota { message, .. }
            | Self::Timeout { message }
            | Self::BadResponse { message } => message,
        }
    }
}

#[async_trait]
pub trait LlmChatClient: Send + Sync {
    async fn complete(
        &self,
        request: ChatCompletionRequest,
    ) -> Result<ChatCompletionSuccess, LlmCallError>;
}

#[derive(Clone)]
pub struct ReqwestLlmChatClient {
    http_client: reqwest::Client,
}

impl ReqwestLlmChatClient {
    pub fn new(http_client: reqwest::Client) -> Self {
        Self { http_client }
    }
}

pub fn is_quota_or_balance_error(body: &str) -> bool {
    check_quota_or_balance(0, body)
}

#[async_trait]
impl LlmChatClient for ReqwestLlmChatClient {
    async fn complete(
        &self,
        req: ChatCompletionRequest,
    ) -> Result<ChatCompletionSuccess, LlmCallError> {
        let normalized_base = normalize_base_url(&req.base_url).map_err(|e| {
            LlmCallError::BadResponse {
                message: e.to_string(),
            }
        })?;
        let url = build_endpoint_url(&normalized_base, "chat/completions");

        let mut payload = Map::new();
        payload.insert("model".into(), json!(req.model_id));
        payload.insert(
            "messages".into(),
            json!([
                { "role": "system", "content": req.system_prompt },
                { "role": "user", "content": req.user_prompt }
            ]),
        );

        let mut thinking_protected = configure_chat_payload(
            &mut payload,
            &req.provider_preset,
            &normalized_base,
            &req.model_id,
            req.disable_thinking,
            req.max_tokens.max(512),
            0.1,
            LlmRequestKind::Batch {
                include_translation: req.include_translation,
            },
        );

        let key_trimmed = req
            .api_key
            .as_deref()
            .map(str::trim)
            .filter(|k| !k.is_empty());
        let masked_key = req.api_key.as_deref().unwrap_or("");
        let timeout = Duration::from_secs(req.timeout_secs.max(15));

        let mut current_payload = payload;
        let mut retried_clean = false;

        let (status, status_code, retry_after_secs, body) = loop {
            let mut builder = self
                .http_client
                .post(&url)
                .header("Accept", "application/json")
                .json(&Value::Object(current_payload.clone()))
                .timeout(timeout);

            if let Some(key) = key_trimmed {
                builder = builder.bearer_auth(key);
            }

            let response = builder.send().await.map_err(|err| {
                if err.is_timeout() {
                    LlmCallError::Timeout {
                        message: format!("请求超时（{}s），结果未知且可能已计费", req.timeout_secs),
                    }
                } else if err.is_connect() {
                    LlmCallError::Transient {
                        status: None,
                        message: "连接接入商失败（请求尚未发出），可重试".into(),
                    }
                } else {
                    LlmCallError::Timeout {
                        message: format!("请求中断，结果未知且可能已计费：{err}"),
                    }
                }
            })?;

            let status = response.status();
            let status_code = status.as_u16();
            let retry_after_secs = response
                .headers()
                .get(reqwest::header::RETRY_AFTER)
                .and_then(|v| v.to_str().ok())
                .and_then(parse_retry_after_secs);

            let body = response.text().await.map_err(|_| LlmCallError::Timeout {
                message: "读取模型响应体中断，结果未知且可能已计费".into(),
            })?;

            if !retried_clean {
                if let Some((cleaned, still_protected)) =
                    sanitize_payload_for_400_retry(&current_payload, status_code, &body)
                {
                    current_payload = cleaned;
                    thinking_protected = still_protected;
                    retried_clean = true;
                    continue;
                }
            }
            break (status, status_code, retry_after_secs, body);
        };

        // Check balance/quota exhaustion (including DeepSeek HTTP 402 & SiliconFlow 403/30001) BEFORE 401/403
        if check_quota_or_balance(status_code, &body) {
            return Err(LlmCallError::AuthOrQuota {
                code: if status_code == 402 {
                    "HTTP_402".into()
                } else {
                    "INSUFFICIENT_BALANCE".into()
                },
                message: format!(
                    "账户余额或配额不足（HTTP {status_code}），已触发熔断暂停队列"
                ),
            });
        }

        if status_code == 401 || status_code == 403 {
            return Err(LlmCallError::AuthOrQuota {
                code: format!("HTTP_{status_code}"),
                message: "API Key 认证失败或无权访问该模型（401/403），已触发熔断暂停队列".into(),
            });
        }

        if status_code == 429 {
            return Err(LlmCallError::RateLimited {
                retry_after_secs,
                message: format!(
                    "触发限流（HTTP 429）{}",
                    retry_after_secs
                        .map(|s| format!("，Retry-After={s}s"))
                        .unwrap_or_default()
                ),
            });
        }

        if status_code >= 500 {
            return Err(LlmCallError::Transient {
                status: Some(status_code),
                message: format!(
                    "接入商服务端临时异常（HTTP {}）：{}",
                    status_code,
                    extract_error_message(status_code, &body, masked_key)
                ),
            });
        }

        if !status.is_success() {
            return Err(LlmCallError::BadResponse {
                message: format!(
                    "接口返回 HTTP {}：{}",
                    status_code,
                    extract_error_message(status_code, &body, masked_key)
                ),
            });
        }

        let parsed: Value = serde_json::from_str(&body).map_err(|_| LlmCallError::BadResponse {
            message: "模型响应不是合法的 JSON".into(),
        })?;

        let (content_opt, reasoning_opt, finish_reason) = extract_choice_text(&parsed);
        let content = match content_opt {
            Some(c) => c,
            None => {
                if reasoning_opt.is_some() && finish_reason.as_deref() == Some("length") {
                    return Err(LlmCallError::BadResponse {
                        message: "推理模型将输出配额耗尽于思考过程（finish_reason=length），未输出最终结果；建议改用非推理模型（如 deepseek-chat）".into(),
                    });
                }
                return Err(LlmCallError::BadResponse {
                    message: "模型返回空内容".into(),
                });
            }
        };

        let prompt_tokens = parsed["usage"]["prompt_tokens"].as_u64().unwrap_or(0);
        let completion_tokens = parsed["usage"]["completion_tokens"].as_u64().unwrap_or(0);

        Ok(ChatCompletionSuccess {
            content,
            prompt_tokens,
            completion_tokens,
            thinking_protected,
        })
    }
}
