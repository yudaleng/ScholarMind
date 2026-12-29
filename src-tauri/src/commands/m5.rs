use tauri::State;

use crate::db::{now_ms, repo};
use crate::error::AppResult;
use crate::models::{AppRuntimeInfo, UpdateCheckResult};
use crate::secrets::{EASYSCHOLAR_SECRET_KEY, PUBMED_API_KEY_SECRET};
use crate::state::AppState;
use crate::updater::{
    check_for_updates, CheckUpdateParams, HttpReleaseFeedClient, DEFAULT_UPDATE_FEED_URL,
    OFFICIAL_RELEASES_PAGE_URL,
};

#[tauri::command]
pub async fn get_app_runtime_info(state: State<'_, AppState>) -> AppResult<AppRuntimeInfo> {
    let has_ncbi = state
        .secrets
        .has_secret(PUBMED_API_KEY_SECRET.to_string())
        .await?;
    let has_easyscholar = state
        .secrets
        .has_secret(EASYSCHOLAR_SECRET_KEY.to_string())
        .await?;
    let settings = state
        .db
        .run(move |conn| repo::load_app_settings(conn, has_ncbi, has_easyscholar))
        .await?;

    Ok(AppRuntimeInfo {
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        app_data_dir: state.app_data_dir.to_string_lossy().to_string(),
        log_dir: state.log_dir.to_string_lossy().to_string(),
        auto_check_updates: settings.auto_check_updates,
        update_feed_url: settings.update_feed_url,
        default_update_feed_url: DEFAULT_UPDATE_FEED_URL.to_string(),
        official_releases_page_url: OFFICIAL_RELEASES_PAGE_URL.to_string(),
        last_update_check_at: settings.last_update_check_at,
    })
}

#[tauri::command]
pub async fn check_app_update(
    state: State<'_, AppState>,
    force: Option<bool>,
) -> AppResult<UpdateCheckResult> {
    let force_check = force.unwrap_or(false);
    let settings = state
        .db
        .run(|conn| repo::load_app_settings(conn, false, false))
        .await?;

    let client = HttpReleaseFeedClient::new(state.http_client.clone());
    let now = now_ms();

    let result = check_for_updates(
        &client,
        CheckUpdateParams {
            current_version: env!("CARGO_PKG_VERSION"),
            feed_url: &settings.update_feed_url,
            auto_check_enabled: settings.auto_check_updates,
            last_checked_at: settings.last_update_check_at,
            now_ms: now,
            force: force_check,
            os: std::env::consts::OS,
            arch: std::env::consts::ARCH,
        },
    )
    .await;

    if matches!(
        result.status.as_str(),
        "up_to_date" | "update_available" | "no_release"
    ) {
        let checked_ts = result.checked_at.unwrap_or(now);
        let _ = state
            .db
            .run(move |conn| repo::record_last_update_check_at(conn, checked_ts))
            .await;
    }

    Ok(result)
}
