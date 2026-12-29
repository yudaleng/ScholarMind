pub mod commands;
pub mod db;
pub mod dedup;
pub mod error;
pub mod importers;
pub mod llm;
pub mod models;
pub mod projects;
pub mod pubmed;
pub mod secrets;
pub mod state;

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use tauri::Manager;
use tauri_plugin_log::{RotationStrategy, Target, TargetKind, TimezoneStrategy};

use crate::db::{repo, Database};
use crate::llm::client::build_http_client;
use crate::pubmed::NcbiRateLimiter;
use crate::secrets::SecretManager;
use crate::state::AppState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(log::LevelFilter::Info)
                .max_file_size(5 * 1024 * 1024)
                .rotation_strategy(RotationStrategy::KeepSome(5))
                .timezone_strategy(TimezoneStrategy::UseLocal)
                .targets([
                    Target::new(TargetKind::Stdout),
                    Target::new(TargetKind::LogDir {
                        file_name: Some("scholarmind".into()),
                    }),
                ])
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_window_state::Builder::new().build())
        .setup(|app| {
            let app_data_dir = app.path().app_data_dir()?;
            let log_dir = app.path().app_log_dir()?;
            std::fs::create_dir_all(&app_data_dir)?;
            std::fs::create_dir_all(&log_dir)?;

            let db_path = app_data_dir.join("scholarmind.sqlite");
            let db = Database::open(&db_path)
                .map_err(|err| std::io::Error::other(err.to_string()))?;

            // Startup self-healing: recover projects stuck in 'downloading' state
            let _ = tauri::async_runtime::block_on(async {
                db.run(|conn| projects::recover_stale_downloading_projects(conn))
                    .await
            });

            let preferred_backend = tauri::async_runtime::block_on(async {
                db.run(|conn| repo::get_secret_backend_preference(conn))
                    .await
            })
            .unwrap_or_default();

            let secrets = SecretManager::initialize(app_data_dir.clone(), preferred_backend)
                .map_err(|err| std::io::Error::other(err.to_string()))?;

            let http_client = build_http_client()
                .map_err(|err| std::io::Error::other(err.to_string()))?;

            log::info!(
                "ScholarMind v{} initialized (db={}, logs={})",
                env!("CARGO_PKG_VERSION"),
                db.path().display(),
                log_dir.display()
            );

            app.manage(AppState {
                db,
                secrets,
                http_client,
                ncbi_limiter: NcbiRateLimiter::new(),
                download_tokens: Arc::new(Mutex::new(HashMap::new())),
                app_data_dir,
                log_dir,
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_bootstrap_state,
            commands::list_providers,
            commands::save_provider,
            commands::delete_provider,
            commands::fetch_provider_models,
            commands::ping_provider_model,
            commands::get_app_settings,
            commands::update_app_settings,
            commands::test_easyscholar_key,
            commands::list_templates,
            commands::get_secret_backend_status,
            commands::set_secret_backend_preference,
            commands::set_vault_protection_mode,
            commands::unlock_secret_vault,
            commands::reset_secret_vault,
            commands::open_log_dir,
            commands::export_diagnostics,
            // M2: Multi-project, PubMed online, Local multi-format importers
            commands::m2::list_projects,
            commands::m2::create_project,
            commands::m2::update_project,
            commands::m2::clone_project_config,
            commands::m2::delete_project,
            commands::m2::get_project_detail,
            commands::m2::list_project_papers,
            commands::m2::get_project_paper_detail,
            commands::m2::remove_project_papers,
            commands::m2::generate_pubmed_query,
            commands::m2::search_pubmed_count,
            commands::m2::download_pubmed_papers,
            commands::m2::cancel_pubmed_download,
            commands::m2::inspect_import_files,
            commands::m2::import_local_files,
        ])
        .run(tauri::generate_context!())
        .expect("error while running ScholarMind Desktop");
}
