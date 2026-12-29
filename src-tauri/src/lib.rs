pub mod commands;
pub mod db;
pub mod error;
pub mod llm;
pub mod models;
pub mod secrets;
pub mod state;

use tauri::Manager;
use tauri_plugin_log::{RotationStrategy, Target, TargetKind, TimezoneStrategy};

use crate::db::{repo, Database};
use crate::llm::client::build_http_client;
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
        ])
        .run(tauri::generate_context!())
        .expect("error while running ScholarMind Desktop");
}
