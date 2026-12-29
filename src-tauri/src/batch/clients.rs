use std::time::Duration;

use async_trait::async_trait;
use serde_json::{json, Map, Value};

use crate::batch::parsing::parse_retry_after_secs;
use crate::llm::client::{build_endpoint_url, normalize_base_url, safe_snippet};
use crate::llm::thinking::apply_thinking_protection;

#[derive(Debug, Clone)]
pub struct ChatCompletionRequest {
    pub base_url: String,
    pub api_key: Option<String>,
    pub model_id: String,
    pub system_prompt: String,
    pub user_prompt: String,
    pub max_tokens: u32,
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
    let lower = body.to_ascii_lowercase();
    lower.contains("30001")
        || lower.contains("insufficient_balance")
        || lower.contains("balance is insufficient")
        || lower.contains("insufficient_quota")
        || lower.contains("account balance")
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
        payload.insert("max_tokens".into(), json!(req.max_tokens.max(512)));
        payload.insert("temperature".into(), json!(0.1));
        payload.insert("stream".into(), json!(false));

        let thinking_protected =
            apply_thinking_protection(&mut payload, &req.model_id, req.disable_thinking);

        let mut builder = self
            .http_client
            .post(&url)
            .header("Accept", "application/json")
            .json(&Value::Object(payload))
            .timeout(Duration::from_secs(req.timeout_secs.max(15)));

        if let Some(key) = req.api_key.as_deref().map(str::trim).filter(|k| !k.is_empty()) {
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
        let masked_key = req.api_key.as_deref().unwrap_or("");

        if status_code == 401 || status_code == 403 {
            return Err(LlmCallError::AuthOrQuota {
                code: format!("HTTP_{status_code}"),
                message: "API Key 认证失败或无权访问该模型（401/403），已触发熔断暂停队列".into(),
            });
        }

        if is_quota_or_balance_error(&body) {
            return Err(LlmCallError::AuthOrQuota {
                code: "INSUFFICIENT_BALANCE".into(),
                message: "账户余额或配额不足（30001/insufficient_balance），已触发熔断暂停队列".into(),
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
                    safe_snippet(&body, masked_key)
                ),
            });
        }

        if !status.is_success() {
            return Err(LlmCallError::BadResponse {
                message: format!(
                    "接口返回 HTTP {}：{}",
                    status_code,
                    safe_snippet(&body, masked_key)
                ),
            });
        }

        let parsed: Value = serde_json::from_str(&body).map_err(|_| LlmCallError::BadResponse {
            message: "模型响应不是合法的 JSON".into(),
        })?;

        let content = parsed["choices"][0]["message"]["content"]
            .as_str()
            .unwrap_or("")
            .trim()
            .to_string();

        if content.is_empty() {
            return Err(LlmCallError::BadResponse {
                message: "模型返回空内容".into(),
            });
        }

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
