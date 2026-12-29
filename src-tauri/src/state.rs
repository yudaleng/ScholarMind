use std::path::PathBuf;

use crate::db::Database;
use crate::secrets::SecretManager;

#[derive(Clone)]
pub struct AppState {
    pub db: Database,
    pub secrets: SecretManager,
    pub http_client: reqwest::Client,
    pub app_data_dir: PathBuf,
    pub log_dir: PathBuf,
}
