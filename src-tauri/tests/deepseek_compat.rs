use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::{Arc, Mutex};
use std::thread;

use async_trait::async_trait;
use scholarmind_desktop_lib::batch::clients::{
    ChatCompletionRequest, LlmChatClient, ReqwestLlmChatClient,
};
use scholarmind_desktop_lib::batch::{
    execute_batch_pipeline, get_paper_analysis_detail, BatchRunConfig, BatchRuntimeRegistry,
    BatchTargetMode, NoopBatchEventSink,
};
use scholarmind_desktop_lib::db::Database;
use scholarmind_desktop_lib::dedup::ingest_papers_batch;
use scholarmind_desktop_lib::easyscholar::{EasyScholarClient, EasyScholarRateLimiter};
use scholarmind_desktop_lib::error::AppResult;
use scholarmind_desktop_lib::llm::client::{build_http_client, fetch_models, ping_model};
use scholarmind_desktop_lib::models::{CreateProjectInput, PaperCandidate};
use scholarmind_desktop_lib::projects;
use scholarmind_desktop_lib::pubmed::generate_pubmed_query_via_llm;
use serde_json::{json, Value};

#[derive(Debug, Clone)]
struct CapturedRequest {
    method: String,
    path: String,
    body: Option<Value>,
}

struct MockHttpServer {
    base_url: String,
    captured: Arc<Mutex<Vec<CapturedRequest>>>,
    _handle: thread::JoinHandle<()>,
}

impl MockHttpServer {
    fn start(responses: Vec<(u16, String)>) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind ephemeral port");
        let addr = listener.local_addr().unwrap();
        let captured = Arc::new(Mutex::new(Vec::new()));
        let captured_bg = Arc::clone(&captured);

        let handle = thread::spawn(move || {
            for (status, resp_body) in responses {
                let Ok((mut stream, _)) = listener.accept() else {
                    break;
                };
                let mut buf = Vec::new();
                let mut chunk = [0u8; 4096];
                let mut header_end = None;
                let mut content_length = 0usize;

                loop {
                    let n = stream.read(&mut chunk).unwrap_or(0);
                    if n == 0 {
                        break;
                    }
                    buf.extend_from_slice(&chunk[..n]);
                    if header_end.is_none() {
                        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                            header_end = Some(pos + 4);
                            let header_str = String::from_utf8_lossy(&buf[..pos]);
                            for line in header_str.lines() {
                                if let Some((k, v)) = line.split_once(':') {
                                    if k.trim().eq_ignore_ascii_case("content-length") {
                                        content_length = v.trim().parse().unwrap_or(0);
                                    }
                                }
                            }
                        }
                    }
                    if let Some(h_end) = header_end {
                        if buf.len() >= h_end + content_length {
                            break;
                        }
                    }
                }

                let h_end = header_end.unwrap_or(buf.len());
                let header_text = String::from_utf8_lossy(&buf[..h_end]);
                let first_line = header_text.lines().next().unwrap_or("");
                let mut parts = first_line.split_whitespace();
                let method = parts.next().unwrap_or("").to_string();
                let path = parts.next().unwrap_or("").to_string();

                let body_bytes = if h_end < buf.len() {
                    &buf[h_end..buf.len().min(h_end + content_length)]
                } else {
                    &[]
                };
                let body = if body_bytes.is_empty() {
                    None
                } else {
                    serde_json::from_slice::<Value>(body_bytes).ok()
                };

                captured_bg.lock().unwrap().push(CapturedRequest {
                    method,
                    path,
                    body,
                });

                let reason = match status {
                    200 => "OK",
                    400 => "Bad Request",
                    401 => "Unauthorized",
                    402 => "Payment Required",
                    _ => "Error",
                };
                let http_resp = format!(
                    "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    resp_body.len(),
                    resp_body
                );
                let _ = stream.write_all(http_resp.as_bytes());
                let _ = stream.flush();
            }
        });

        Self {
            base_url: format!("http://127.0.0.1:{}", addr.port()),
            captured,
            _handle: handle,
        }
    }

    fn captured(&self) -> Vec<CapturedRequest> {
        self.captured.lock().unwrap().clone()
    }
}

struct DummyEasyScholar;
#[async_trait]
impl EasyScholarClient for DummyEasyScholar {
    async fn fetch_publication_rank(&self, _j: &str, _k: &str) -> AppResult<Value> {
        Ok(json!({ "code": 200, "data": { "officialRank": { "all": {} } } }))
    }
}

fn sample_paper(id: &str, title: &str, abs: &str) -> PaperCandidate {
    PaperCandidate {
        pmid: Some(id.into()),
        doi: Some(format!("10.1000/ds-{id}")),
        title: title.into(),
        authors: vec!["Wei Chen".into()],
        journal_full: Some("Nature".into()),
        journal_abbr: Some("Nature".into()),
        publication_year: Some(2025),
        keywords: vec!["DeepSeek".into()],
        abstract_text: Some(abs.into()),
        extra_fields: Default::default(),
        raw_record: None,
        source_type: "pubmed_online".into(),
        source_file: None,
    }
}

#[tokio::test]
async fn deepseek_fetch_models_works_with_and_without_v1_prefix() {
    let models_json = json!({
        "object": "list",
        "data": [
            {"id": "deepseek-chat", "object": "model", "owned_by": "deepseek"},
            {"id": "deepseek-reasoner", "object": "model", "owned_by": "deepseek"}
        ]
    })
    .to_string();

    let server = MockHttpServer::start(vec![(200, models_json.clone()), (200, models_json)]);
    let client = build_http_client().unwrap();

    // Without /v1 (like https://api.deepseek.com)
    let res_root = fetch_models(&client, "p1", "deepseek", &server.base_url, Some("sk-test"))
        .await
        .unwrap();
    assert_eq!(res_root.models.len(), 2);
    assert_eq!(res_root.models[0].id, "deepseek-chat");
    assert_eq!(res_root.models[1].id, "deepseek-reasoner");
    assert!(res_root.models.iter().all(|m| !m.is_thinking));

    // With /v1 (like https://api.deepseek.com/v1)
    let v1_url = format!("{}/v1", server.base_url);
    let res_v1 = fetch_models(&client, "p1", "deepseek", &v1_url, Some("sk-test"))
        .await
        .unwrap();
    assert_eq!(res_v1.models.len(), 2);

    let reqs = server.captured();
    assert_eq!(reqs.len(), 2);
    assert_eq!(reqs[0].method, "GET");
    assert_eq!(reqs[0].path, "/models");
    assert_eq!(reqs[1].path, "/v1/models");
}

#[tokio::test]
async fn deepseek_ping_never_sends_enable_thinking_and_handles_reasoner_correctly() {
    let chat_resp = json!({
        "id": "chatcmpl-1",
        "choices": [{
            "index": 0,
            "message": { "role": "assistant", "content": "OK" },
            "finish_reason": "stop"
        }]
    })
    .to_string();
    let reasoner_resp = json!({
        "id": "chatcmpl-2",
        "choices": [{
            "index": 0,
            "message": {
                "role": "assistant",
                "reasoning_content": "The user wants me to reply with OK only.",
                "content": "OK"
            },
            "finish_reason": "stop"
        }]
    })
    .to_string();
    let sf_resp = chat_resp.clone();
    let openai_resp = chat_resp.clone();

    let server = MockHttpServer::start(vec![
        (200, chat_resp),
        (200, reasoner_resp),
        (200, sf_resp),
        (200, openai_resp),
    ]);
    let client = build_http_client().unwrap();

    // 1. DeepSeek official deepseek-chat (no /v1)
    let p1 = ping_model(
        &client,
        "p-ds",
        "deepseek",
        &server.base_url,
        Some("sk-ds"),
        "deepseek-chat",
        true,
    )
    .await
    .unwrap();
    assert!(p1.ok);
    assert!(!p1.thinking_protected);
    assert_eq!(p1.reply_preview.as_deref(), Some("OK"));

    // 2. DeepSeek official deepseek-reasoner (with /v1)
    let p2 = ping_model(
        &client,
        "p-ds",
        "deepseek",
        &format!("{}/v1", server.base_url),
        Some("sk-ds"),
        "deepseek-reasoner",
        true,
    )
    .await
    .unwrap();
    assert!(p2.ok);
    assert!(!p2.thinking_protected);
    assert_eq!(p2.reply_preview.as_deref(), Some("OK"));

    // 3. SiliconFlow thinking model MUST keep enable_thinking: false
    let p3 = ping_model(
        &client,
        "p-sf",
        "siliconflow",
        &format!("{}/v1", server.base_url),
        Some("sk-sf"),
        "deepseek-ai/DeepSeek-V3.2",
        true,
    )
    .await
    .unwrap();
    assert!(p3.ok);
    assert!(p3.thinking_protected);

    // 4. OpenAI preset MUST NOT send enable_thinking even if model ID looks like thinking
    let p4 = ping_model(
        &client,
        "p-oa",
        "openai",
        &format!("{}/v1", server.base_url),
        Some("sk-oa"),
        "deepseek-v3.2",
        true,
    )
    .await
    .unwrap();
    assert!(p4.ok);
    assert!(!p4.thinking_protected);

    let reqs = server.captured();
    assert_eq!(reqs.len(), 4);

    // Check DeepSeek chat payload
    assert_eq!(reqs[0].path, "/chat/completions");
    let b0 = reqs[0].body.as_ref().unwrap();
    assert!(b0.get("enable_thinking").is_none());
    assert_eq!(b0["max_tokens"], json!(16));

    // Check DeepSeek reasoner payload: no enable_thinking, no temperature, max_tokens >= 512
    assert_eq!(reqs[1].path, "/v1/chat/completions");
    let b1 = reqs[1].body.as_ref().unwrap();
    assert!(b1.get("enable_thinking").is_none());
    assert!(b1.get("temperature").is_none());
    assert!(b1["max_tokens"].as_u64().unwrap() >= 512);

    // Check SiliconFlow payload: MUST have enable_thinking: false
    let b2 = reqs[2].body.as_ref().unwrap();
    assert_eq!(b2["enable_thinking"], json!(false));

    // Check OpenAI payload: MUST NOT have enable_thinking
    let b3 = reqs[3].body.as_ref().unwrap();
    assert!(b3.get("enable_thinking").is_none());
}

#[tokio::test]
async fn deepseek_query_generation_supports_reasoner_and_omits_enable_thinking() {
    let resp = json!({
        "choices": [{
            "index": 0,
            "message": {
                "role": "assistant",
                "reasoning_content": "Building a PubMed MeSH Boolean search string...",
                "content": "(\"gut microbiota\"[MeSH Terms] AND \"immunotherapy\"[Title/Abstract])"
            },
            "finish_reason": "stop"
        }]
    })
    .to_string();

    let server = MockHttpServer::start(vec![(200, resp)]);
    let client = build_http_client().unwrap();

    let res = generate_pubmed_query_via_llm(
        &client,
        "p-ds",
        "deepseek",
        &format!("{}/v1", server.base_url),
        Some("sk-ds"),
        "deepseek-reasoner",
        "肠道菌群与肿瘤免疫治疗",
        true,
    )
    .await
    .unwrap();

    assert!(!res.thinking_protected);
    assert_eq!(
        res.query,
        "(\"gut microbiota\"[MeSH Terms] AND \"immunotherapy\"[Title/Abstract])"
    );

    let reqs = server.captured();
    let body = reqs[0].body.as_ref().unwrap();
    assert!(body.get("enable_thinking").is_none());
    assert!(body.get("temperature").is_none());
    assert!(body["max_tokens"].as_u64().unwrap() >= 4096);
}

#[tokio::test]
async fn deepseek_batch_joint_translation_and_402_immediate_circuit_break() {
    // Part A: Successful joint translation + extraction with deepseek-reasoner
    let ok_resp = json!({
        "choices": [{
            "index": 0,
            "message": {
                "role": "assistant",
                "reasoning_content": "Analyzing study design and translating title and abstract...",
                "content": "{\"title_zh\":\"人工智能在医学影像中的应用\",\"abstract_zh\":\"本研究评估了深度学习模型。\",\"core_conclusion\":\"准确率显著提升\"}"
            },
            "finish_reason": "stop"
        }],
        "usage": { "prompt_tokens": 210, "completion_tokens": 340 }
    })
    .to_string();

    let server_ok = MockHttpServer::start(vec![(200, ok_resp)]);
    let tmp = tempfile::tempdir().unwrap();
    let db = Database::open(tmp.path().join("deepseek_test.sqlite")).unwrap();
    let proj = db
        .run(|conn| {
            projects::create_project(
                conn,
                CreateProjectInput {
                    name: "DeepSeek Joint Test".into(),
                    description: "".into(),
                    source_mode: Some("pubmed_online".into()),
                    template_id: None,
                    download_limit: Some(20),
                    selected_metrics: vec![],
                    include_translation: Some(true),
                },
            )
        })
        .await
        .unwrap();
    let pid = proj.id.clone();
    db.run(move |conn| {
        ingest_papers_batch(
            conn,
            &pid,
            vec![sample_paper(
                "9001",
                "AI in Medical Imaging",
                "We evaluated a deep learning model.",
            )],
        )
    })
    .await
    .unwrap();

    let llm = Arc::new(ReqwestLlmChatClient::new(build_http_client().unwrap()));
    let snap = execute_batch_pipeline(
        db.clone(),
        BatchRuntimeRegistry::new(),
        llm,
        Arc::new(DummyEasyScholar),
        EasyScholarRateLimiter::new(),
        Arc::new(NoopBatchEventSink),
        BatchRunConfig {
            project_id: proj.id.clone(),
            mode: BatchTargetMode::PendingOnly,
            concurrency: 1,
            timeout_secs: 30,
            include_easyscholar: false,
            disable_thinking: true,
            include_translation: true,
            rerun_missing_translation: false,
            provider_id: "p-ds".into(),
            provider_preset: "deepseek".into(),
            base_url: format!("{}/v1", server_ok.base_url),
            api_key: Some("sk-ds".into()),
            model_id: "deepseek-reasoner".into(),
            model_pricing: None,
            easyscholar_key: None,
            base_backoff_ms: 0,
        },
    )
    .await
    .unwrap();

    assert_eq!(snap.status, "completed");
    assert_eq!(snap.succeeded_count, 1);

    let reqs_ok = server_ok.captured();
    assert_eq!(reqs_ok.len(), 1);
    let b_ok = reqs_ok[0].body.as_ref().unwrap();
    assert!(b_ok.get("enable_thinking").is_none());
    assert!(b_ok.get("temperature").is_none());
    assert!(b_ok["max_tokens"].as_u64().unwrap() >= 16_384);

    let pid_q = proj.id.clone();
    let papers = db
        .run(move |c| projects::list_project_papers(c, &pid_q, Default::default()))
        .await
        .unwrap();
    let paper_id = papers[0].paper_id.clone();
    let pid_d = proj.id.clone();
    let detail = db
        .run(move |c| get_paper_analysis_detail(c, &pid_d, &paper_id))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(detail.title_zh.as_deref(), Some("人工智能在医学影像中的应用"));
    assert_eq!(detail.abstract_zh.as_deref(), Some("本研究评估了深度学习模型。"));

    // Part B: DeepSeek Official HTTP 402 Insufficient Balance MUST trigger immediate circuit break!
    let ds_402_body = json!({
        "error": {
            "message": "Insufficient Balance",
            "type": "unknown_error",
            "param": null,
            "code": "invalid_request_error"
        }
    })
    .to_string();

    // Only provide 1 response — if the scheduler didn't circuit-break, remaining 3 papers would try to connect!
    let server_402 = MockHttpServer::start(vec![(402, ds_402_body)]);
    let proj_402 = db
        .run(|conn| {
            projects::create_project(
                conn,
                CreateProjectInput {
                    name: "DeepSeek 402 Circuit Break".into(),
                    description: "".into(),
                    source_mode: Some("pubmed_online".into()),
                    template_id: None,
                    download_limit: Some(20),
                    selected_metrics: vec![],
                    include_translation: Some(false),
                },
            )
        })
        .await
        .unwrap();
    let pid_402 = proj_402.id.clone();
    db.run(move |conn| {
        ingest_papers_batch(
            conn,
            &pid_402,
            vec![
                sample_paper("9101", "Paper 1", "Abstract 1"),
                sample_paper("9102", "Paper 2", "Abstract 2"),
                sample_paper("9103", "Paper 3", "Abstract 3"),
                sample_paper("9104", "Paper 4", "Abstract 4"),
            ],
        )
    })
    .await
    .unwrap();

    let llm_402 = Arc::new(ReqwestLlmChatClient::new(build_http_client().unwrap()));
    let snap_402 = execute_batch_pipeline(
        db.clone(),
        BatchRuntimeRegistry::new(),
        llm_402,
        Arc::new(DummyEasyScholar),
        EasyScholarRateLimiter::new(),
        Arc::new(NoopBatchEventSink),
        BatchRunConfig {
            project_id: proj_402.id.clone(),
            mode: BatchTargetMode::PendingOnly,
            concurrency: 1,
            timeout_secs: 30,
            include_easyscholar: false,
            disable_thinking: true,
            include_translation: false,
            rerun_missing_translation: false,
            provider_id: "p-ds".into(),
            provider_preset: "deepseek".into(),
            base_url: server_402.base_url.clone(),
            api_key: Some("sk-ds".into()),
            model_id: "deepseek-chat".into(),
            model_pricing: None,
            easyscholar_key: None,
            base_backoff_ms: 0,
        },
    )
    .await
    .unwrap();

    assert_eq!(snap_402.status, "paused");
    assert_eq!(
        snap_402.pause_reason.as_deref(),
        Some("auth_or_quota_circuit_break")
    );
    assert_eq!(snap_402.failed_count, 1);
    assert_eq!(
        server_402.captured().len(),
        1,
        "HTTP 402 must immediately circuit-break leaving remaining 3 papers untouched"
    );
}

#[tokio::test]
async fn graceful_400_fallback_retries_once_without_unknown_extension_field() {
    let err_400 = json!({
        "error": {
            "message": "Unrecognized request argument supplied: enable_thinking",
            "type": "invalid_request_error"
        }
    })
    .to_string();
    let ok_ping = json!({
        "choices": [{ "index": 0, "message": { "role": "assistant", "content": "OK" }, "finish_reason": "stop" }]
    })
    .to_string();
    let ok_batch = json!({
        "choices": [{ "index": 0, "message": { "role": "assistant", "content": "{\"core_conclusion\":\"Fallback OK\"}" }, "finish_reason": "stop" }],
        "usage": { "prompt_tokens": 50, "completion_tokens": 20 }
    })
    .to_string();

    let server = MockHttpServer::start(vec![
        (400, err_400.clone()),
        (200, ok_ping),
        (400, err_400),
        (200, ok_batch),
    ]);
    let client = build_http_client().unwrap();

    // 1. Ping fallback on a SiliconFlow-preset proxy that rejects enable_thinking
    let ping_res = ping_model(
        &client,
        "p-sf",
        "siliconflow",
        &format!("{}/v1", server.base_url),
        Some("sk-sf"),
        "Qwen/Qwen3-32B",
        true,
    )
    .await
    .unwrap();
    assert!(ping_res.ok);
    assert!(
        !ping_res.thinking_protected,
        "after stripping enable_thinking, thinking_protected must reflect false"
    );

    // 2. Batch ReqwestLlmChatClient fallback on HTTP 400 rejecting enable_thinking
    let batch_client = ReqwestLlmChatClient::new(client);
    let batch_res = batch_client
        .complete(ChatCompletionRequest {
            provider_preset: "siliconflow".into(),
            base_url: format!("{}/v1", server.base_url),
            api_key: Some("sk-sf".into()),
            model_id: "Qwen/Qwen3-32B".into(),
            system_prompt: "Extract JSON".into(),
            user_prompt: "Paper text".into(),
            max_tokens: 2000,
            include_translation: false,
            timeout_secs: 30,
            disable_thinking: true,
        })
        .await
        .unwrap();
    assert!(!batch_res.thinking_protected);
    assert!(batch_res.content.contains("Fallback OK"));

    let reqs = server.captured();
    assert_eq!(reqs.len(), 4);
    assert_eq!(reqs[0].body.as_ref().unwrap()["enable_thinking"], json!(false));
    assert!(reqs[1].body.as_ref().unwrap().get("enable_thinking").is_none());
    assert_eq!(reqs[2].body.as_ref().unwrap()["enable_thinking"], json!(false));
    assert!(reqs[3].body.as_ref().unwrap().get("enable_thinking").is_none());
}
