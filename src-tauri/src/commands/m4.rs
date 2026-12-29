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
    edited_json: Option<Value>,
    edited_title_zh: Option<String>,
    edited_abstract_zh: Option<String>,
) -> AppResult<AnalysisDetailDto> {
    state
        .db
        .run(move |conn| {
            review::save_paper_analysis_edits(
                conn,
                &project_id,
                &paper_id,
                edited_json,
                edited_title_zh,
                edited_abstract_zh,
            )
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

const OPEN_ALLOWED_EXTENSIONS: &[&str] = &["xlsx", "csv", "ris", "bib", "json"];
const REVEAL_ALLOWED_EXTENSIONS: &[&str] = &["xlsx", "csv", "ris", "bib", "json", "zip", "log"];

pub fn validate_local_file_path(raw: &str, allowed_exts: &[&str]) -> AppResult<PathBuf> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::Validation("文件路径不能为空".into()));
    }
    if trimmed.contains("://") {
        return Err(AppError::Validation(
            "出于安全限制，不允许使用协议 URL 打开本地路径".into(),
        ));
    }
    let canonical = std::fs::canonicalize(trimmed)
        .map_err(|err| AppError::Validation(format!("目标文件不存在或无法访问：{err}")))?;
    let meta = std::fs::metadata(&canonical)
        .map_err(|err| AppError::Io(format!("读取目标文件属性失败：{err}")))?;
    if !meta.is_file() {
        return Err(AppError::Validation("仅允许操作普通数据文件".into()));
    }
    let ext = canonical
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if !allowed_exts.iter().any(|allowed| *allowed == ext) {
        return Err(AppError::Validation(format!(
            "出于安全限制，不允许打开扩展名为 '.{ext}' 的文件"
        )));
    }
    Ok(canonical)
}

#[tauri::command]
pub async fn open_local_file(app: AppHandle, path: String) -> AppResult<()> {
    let canonical =
        tokio::task::spawn_blocking(move || validate_local_file_path(&path, OPEN_ALLOWED_EXTENSIONS))
            .await
            .map_err(|err| AppError::Internal(format!("校验文件路径任务异常：{err}")))??;
    let path_str = canonical.to_string_lossy().to_string();
    app.opener()
        .open_path(&path_str, None::<&str>)
        .map_err(|err| AppError::Io(format!("无法打开文件：{err}")))
}

#[tauri::command]
pub async fn reveal_local_file(app: AppHandle, path: String) -> AppResult<()> {
    let canonical = tokio::task::spawn_blocking(move || {
        validate_local_file_path(&path, REVEAL_ALLOWED_EXTENSIONS)
    })
    .await
    .map_err(|err| AppError::Internal(format!("校验文件路径任务异常：{err}")))??;
    app.opener()
        .reveal_item_in_dir(&canonical)
        .map_err(|err| AppError::Io(format!("无法在文件管理器中定位文件：{err}")))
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

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn local_file_validator_blocks_executables_and_urls_and_allows_data_files() {
        let dir = tempdir().unwrap();
        let xlsx = dir.path().join("report.xlsx");
        let zip = dir.path().join("backup.scholarmind.zip");
        let sh = dir.path().join("evil.sh");
        let exe = dir.path().join("evil.exe");
        std::fs::write(&xlsx, b"ok").unwrap();
        std::fs::write(&zip, b"ok").unwrap();
        std::fs::write(&sh, b"#!/bin/sh").unwrap();
        std::fs::write(&exe, b"MZ").unwrap();

        assert!(validate_local_file_path(xlsx.to_str().unwrap(), OPEN_ALLOWED_EXTENSIONS).is_ok());
        assert!(validate_local_file_path(zip.to_str().unwrap(), OPEN_ALLOWED_EXTENSIONS).is_err());
        assert!(validate_local_file_path(zip.to_str().unwrap(), REVEAL_ALLOWED_EXTENSIONS).is_ok());
        assert!(validate_local_file_path(sh.to_str().unwrap(), OPEN_ALLOWED_EXTENSIONS).is_err());
        assert!(validate_local_file_path(exe.to_str().unwrap(), OPEN_ALLOWED_EXTENSIONS).is_err());
        assert!(validate_local_file_path("smb://evil/share/a.xlsx", OPEN_ALLOWED_EXTENSIONS).is_err());
        assert!(validate_local_file_path("file:///etc/passwd", REVEAL_ALLOWED_EXTENSIONS).is_err());
    }
}
