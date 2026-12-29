use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use tokio_util::sync::CancellationToken;

use crate::db::Database;
use crate::pubmed::NcbiRateLimiter;
use crate::secrets::SecretManager;

#[derive(Clone)]
pub struct AppState {
    pub db: Database,
    pub secrets: SecretManager,
    pub http_client: reqwest::Client,
    pub ncbi_limiter: NcbiRateLimiter,
    pub download_tokens: Arc<Mutex<HashMap<String, CancellationToken>>>,
    pub app_data_dir: PathBuf,
    pub log_dir: PathBuf,
}
