use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use tokio_util::sync::CancellationToken;

use crate::batch::BatchRuntimeRegistry;
use crate::db::Database;
use crate::easyscholar::EasyScholarRateLimiter;
use crate::models::PubMedDownloadProgressEvent;
use crate::pubmed::NcbiRateLimiter;
use crate::secrets::SecretManager;

#[derive(Clone)]
pub struct AppState {
    pub db: Database,
    pub secrets: SecretManager,
    pub http_client: reqwest::Client,
    pub ncbi_limiter: NcbiRateLimiter,
    pub easyscholar_limiter: EasyScholarRateLimiter,
    pub download_tokens: Arc<Mutex<HashMap<String, CancellationToken>>>,
    pub active_downloads: Arc<Mutex<HashMap<String, PubMedDownloadProgressEvent>>>,
    pub batch_runtime: BatchRuntimeRegistry,
    pub app_data_dir: PathBuf,
    pub log_dir: PathBuf,
}
