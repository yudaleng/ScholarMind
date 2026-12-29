use std::path::PathBuf;

use serde_json::Value;
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

use crate::backup;
use crate::error::{AppError, AppResult};
use crate::export;
use crate::models::{
    AnalysisDetailDto, BackupArchivePreview, BackupExportResult, BackupImportResult,
    ExportProjectPapersRequest, ExportResultDto, ProjectPaperFilter, ReviewPaperRowDto,
    ScreeningUpdateResult, UpdateScreeningInput,
};
use crate::review;
use crate::state::AppState;

// ── Screening, CoW Edits & Multi-Dim Review Query IPC ─────────────────────

#[tauri::command]
pub async fn update_paper_screening(
    state: State<'_, AppState>,
    input: UpdateScreeningInput,
) -> AppResult<ScreeningUpdateResult> {
    state
        .db
        .run(move |conn| {
            review::update_paper_screening(
                conn,
                &input.project_id,
                &input.paper_ids,
                &input.screening_status,
                input.screening_note,
            )
        })
        .await
}

#[tauri::command]
pub async fn save_paper_analysis_edits(
    state: State<'_, AppState>,
    project_id: String,
    paper_id: String,
    edited_json: Value,
) -> AppResult<AnalysisDetailDto> {
    state
        .db
        .run(move |conn| {
            review::save_paper_analysis_edits(conn, &project_id, &paper_id, edited_json)
        })
        .await
}

#[tauri::command]
pub async fn reset_paper_analysis_edits(
    state: State<'_, AppState>,
    project_id: String,
    paper_id: String,
) -> AppResult<Option<AnalysisDetailDto>> {
    state
        .db
        .run(move |conn| review::reset_paper_analysis_edits(conn, &project_id, &paper_id))
        .await
}

#[tauri::command]
pub async fn list_review_papers(
    state: State<'_, AppState>,
    project_id: String,
    filter: Option<ProjectPaperFilter>,
) -> AppResult<Vec<ReviewPaperRowDto>> {
    let f = filter.unwrap_or_default();
    state
        .db
        .run(move |conn| review::list_review_papers(conn, &project_id, &f))
        .await
}

// ── Multi-Format Export IPC ───────────────────────────────────────────────

#[tauri::command]
pub async fn export_project_papers(
    state: State<'_, AppState>,
    request: ExportProjectPapersRequest,
) -> AppResult<ExportResultDto> {
    state
        .db
        .run(move |conn| export::export_project_papers(conn, &request))
        .await
}

#[tauri::command]
pub async fn open_local_file(app: AppHandle, path: String) -> AppResult<()> {
    let trimmed = path.trim().to_string();
    if trimmed.is_empty() {
        return Err(AppError::Validation("文件路径不能为空".into()));
    }
    app.opener()
        .open_path(&trimmed, None::<&str>)
        .map_err(|err| AppError::Io(format!("无法打开文件：{err}")))
}

// ── Secret-Free .scholarmind.zip Backup & Migration IPC ───────────────────

#[tauri::command]
pub async fn export_full_backup(
    state: State<'_, AppState>,
    output_path: String,
) -> AppResult<BackupExportResult> {
    let path = PathBuf::from(output_path.trim());
    state
        .db
        .run(move |conn| backup::export_full_backup(conn, &path))
        .await
}

#[tauri::command]
pub async fn export_project_bundle(
    state: State<'_, AppState>,
    project_id: String,
    output_path: String,
) -> AppResult<BackupExportResult> {
    let path = PathBuf::from(output_path.trim());
    state
        .db
        .run(move |conn| backup::export_project_bundle(conn, &project_id, &path))
        .await
}

#[tauri::command]
pub async fn inspect_backup_archive(archive_path: String) -> AppResult<BackupArchivePreview> {
    let path = PathBuf::from(archive_path.trim());
    tokio::task::spawn_blocking(move || backup::inspect_backup_archive(&path))
        .await
        .map_err(|err| AppError::Internal(format!("校验备份包任务异常：{err}")))?
}

#[tauri::command]
pub async fn import_backup_archive(
    state: State<'_, AppState>,
    archive_path: String,
) -> AppResult<BackupImportResult> {
    let path = PathBuf::from(archive_path.trim());
    state
        .db
        .run(move |conn| backup::import_backup_archive(conn, &path))
        .await
}
