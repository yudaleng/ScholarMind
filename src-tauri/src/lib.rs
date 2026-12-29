pub mod backup;
pub mod batch;
pub mod commands;
pub mod db;
pub mod dedup;
pub mod easyscholar;
pub mod error;
pub mod export;
pub mod importers;
pub mod llm;
pub mod models;
pub mod projects;
pub mod pubmed;
pub mod review;
pub mod secrets;
pub mod state;
pub mod templates;
pub mod updater;

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use tauri::{Emitter, Manager, WindowEvent};
use tauri_plugin_log::{RotationStrategy, Target, TargetKind, TimezoneStrategy};

use crate::batch::{
    recover_interrupted_batch_runs, spawn_sleep_watchdog, BatchRuntimeRegistry,
    TauriBatchEventSink, APP_CLOSE_WHILE_RUNNING_EVENT,
};
use crate::db::{repo, Database};
use crate::easyscholar::EasyScholarRateLimiter;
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

            // Startup self-healing:
            // 1) Reset stale 'downloading' projects -> 'paused'
            // 2) Reset stale 'running' projects -> 'paused' & 'running' analysis_results -> 'unknown_billed'
            tauri::async_runtime::block_on(async {
                let _ = db
                    .run(|conn| projects::recover_stale_downloading_projects(conn))
                    .await;
                let _ = db.run(recover_interrupted_batch_runs).await;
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

            let batch_runtime = BatchRuntimeRegistry::new();

            // Launch cross-platform system sleep / lid-close watchdog
            let watchdog_sink = Arc::new(TauriBatchEventSink::new(app.handle().clone()));
            spawn_sleep_watchdog(batch_runtime.clone(), db.clone(), watchdog_sink);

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
                easyscholar_limiter: EasyScholarRateLimiter::new(),
                download_tokens: Arc::new(Mutex::new(HashMap::new())),
                active_downloads: Arc::new(Mutex::new(HashMap::new())),
                batch_runtime,
                app_data_dir,
                log_dir,
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let app_handle = window.app_handle();
                if let Some(state) = app_handle.try_state::<AppState>() {
                    let has_active_downloads = state
                        .download_tokens
                        .lock()
                        .map(|g| !g.is_empty())
                        .unwrap_or(false);
                    if state.batch_runtime.has_active_runs() || has_active_downloads {
                        api.prevent_close();
                        let _ = app_handle.emit(APP_CLOSE_WHILE_RUNNING_EVENT, true);
                    }
                }
            }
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
            commands::get_dashboard_summary,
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
            commands::m2::list_active_downloads,
            commands::m2::inspect_import_files,
            commands::m2::import_local_files,
            // M3: Custom templates, EasyScholar 41 metrics, Batch analysis scheduler
            commands::m3::save_template,
            commands::m3::duplicate_template,
            commands::m3::delete_template,
            commands::m3::preview_template_prompt,
            commands::m3::export_template_json,
            commands::m3::import_template_json,
            commands::m3::list_easyscholar_metric_catalog,
            commands::m3::get_project_journal_metrics,
            commands::m3::refresh_project_journal_metrics,
            commands::m3::prepare_batch_analysis,
            commands::m3::start_batch_analysis,
            commands::m3::pause_batch_analysis,
            commands::m3::resume_batch_analysis,
            commands::m3::rerun_single_paper,
            commands::m3::retry_failed_papers,
            commands::m3::get_batch_runtime_status,
            commands::m3::get_paper_analysis_detail,
            commands::m3::pause_all_and_exit,
            // M4: Screening, CoW manual edits, multi-dim review, multi-format export, backup
            commands::m4::update_paper_screening,
            commands::m4::save_paper_analysis_edits,
            commands::m4::reset_paper_analysis_edits,
            commands::m4::list_review_papers,
            commands::m4::export_project_papers,
            commands::m4::open_local_file,
            commands::m4::reveal_local_file,
            commands::m4::export_full_backup,
            commands::m4::export_project_bundle,
            commands::m4::inspect_backup_archive,
            commands::m4::import_backup_archive,
            // M5: In-app update check & runtime info
            commands::m5::check_app_update,
            commands::m5::get_app_runtime_info,
        ])
        .run(tauri::generate_context!())
        .expect("error while running ScholarMind Desktop");
}
