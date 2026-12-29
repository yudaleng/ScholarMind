pub mod migrations;
pub mod repo;
pub mod seeds;

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use rusqlite::Connection;
use uuid::Uuid;

use crate::error::{AppError, AppResult};

pub fn new_id() -> String {
    Uuid::now_v7().to_string()
}

pub fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

#[derive(Clone)]
pub struct Database {
    conn: Arc<Mutex<Connection>>,
    path: PathBuf,
}

impl Database {
    pub fn open(path: impl AsRef<Path>) -> AppResult<Self> {
        let path = path.as_ref().to_path_buf();
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let mut conn = Connection::open(&path)?;
        configure_connection(&conn)?;
        migrations::run_migrations(&mut conn)?;
        seeds::seed_builtin_templates(&mut conn)?;

        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
            path,
        })
    }

    #[cfg(test)]
    pub fn open_in_memory() -> AppResult<Self> {
        let mut conn = Connection::open_in_memory()?;
        configure_connection(&conn)?;
        migrations::run_migrations(&mut conn)?;
        seeds::seed_builtin_templates(&mut conn)?;

        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
            path: PathBuf::from(":memory:"),
        })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Execute any synchronous SQLite closure safely inside `tokio::task::spawn_blocking`.
    pub async fn run<F, T>(&self, f: F) -> AppResult<T>
    where
        F: FnOnce(&mut Connection) -> AppResult<T> + Send + 'static,
        T: Send + 'static,
    {
        let conn = Arc::clone(&self.conn);
        tokio::task::spawn_blocking(move || {
            let mut guard = conn
                .lock()
                .map_err(|_| AppError::Database("数据库连接锁已损坏".into()))?;
            f(&mut guard)
        })
        .await
        .map_err(|err| AppError::Internal(format!("后台数据库任务异常中止: {err}")))?
    }
}

fn configure_connection(conn: &Connection) -> AppResult<()> {
    conn.execute_batch(
        "
        PRAGMA journal_mode = WAL;
        PRAGMA foreign_keys = ON;
        PRAGMA busy_timeout = 5000;
        PRAGMA synchronous = NORMAL;
        ",
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::migrations::{current_version, LATEST_SCHEMA_VERSION};
    use crate::db::repo;
    use tempfile::tempdir;

    #[test]
    fn uuid_v7_is_version_7_and_unique() {
        let id1 = new_id();
        let id2 = new_id();
        assert_ne!(id1, id2);
        let parsed = Uuid::parse_str(&id1).expect("valid uuid");
        assert_eq!(parsed.get_version_num(), 7);
    }

    #[test]
    fn opens_with_wal_migrations_and_idempotent_builtin_templates() {
        let dir = tempdir().expect("tempdir");
        let db_path = dir.path().join("scholarmind.sqlite");

        {
            let db = Database::open(&db_path).expect("open db first time");
            let guard = db.conn.lock().unwrap();
            let mode: String = guard
                .query_row("PRAGMA journal_mode;", [], |r| r.get(0))
                .unwrap();
            assert_eq!(mode.to_lowercase(), "wal");
            let fk: i64 = guard
                .query_row("PRAGMA foreign_keys;", [], |r| r.get(0))
                .unwrap();
            assert_eq!(fk, 1);
            assert_eq!(current_version(&guard).unwrap(), LATEST_SCHEMA_VERSION);

            let templates = repo::list_templates(&guard).unwrap();
            assert_eq!(templates.len(), 3);
            let slugs: Vec<&str> = templates.iter().map(|t| t.slug.as_str()).collect();
            assert!(slugs.contains(&"general-abstract-reading"));
            assert!(slugs.contains(&"clinical-pico"));
            assert!(slugs.contains(&"review-screening"));
        }

        // Re-opening must be idempotent and keep exactly 3 templates
        {
            let db = Database::open(&db_path).expect("re-open db");
            let guard = db.conn.lock().unwrap();
            let templates = repo::list_templates(&guard).unwrap();
            assert_eq!(templates.len(), 3);
        }
    }

    #[test]
    fn enforces_partial_unique_indexes_on_papers_and_soft_delete() {
        let db = Database::open_in_memory().unwrap();
        let guard = db.conn.lock().unwrap();
        let now = now_ms();

        guard
            .execute(
                "INSERT INTO papers (id, canonical_pmid, canonical_doi, title_norm, title, created_at, updated_at)
                 VALUES (?1, '123456', '10.1000/test', 'sample title', 'Sample Title', ?2, ?2)",
                rusqlite::params![new_id(), now],
            )
            .unwrap();

        // Duplicate active PMID should fail
        let dup = guard.execute(
            "INSERT INTO papers (id, canonical_pmid, canonical_doi, title_norm, title, created_at, updated_at)
             VALUES (?1, '123456', NULL, 'another', 'Another', ?2, ?2)",
            rusqlite::params![new_id(), now],
        );
        assert!(dup.is_err());

        // Soft-deleting the first paper allows inserting the PMID again
        guard
            .execute(
                "UPDATE papers SET deleted_at = ?1 WHERE canonical_pmid = '123456'",
                rusqlite::params![now],
            )
            .unwrap();

        guard
            .execute(
                "INSERT INTO papers (id, canonical_pmid, canonical_doi, title_norm, title, created_at, updated_at)
                 VALUES (?1, '123456', NULL, 'restored', 'Restored', ?2, ?2)",
                rusqlite::params![new_id(), now],
            )
            .unwrap();
    }

    #[test]
    fn v1_to_v2_migration_is_idempotent_and_preserves_existing_data() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();

        // Simulate an existing v1 database before v2 migration
        let v1_sql = include_str!("migrations/001_initial_schema.sql");
        conn.execute_batch(v1_sql).unwrap();
        conn.pragma_update(None, "user_version", 1i64).unwrap();
        seeds::seed_builtin_templates(&mut conn).unwrap();

        let now = now_ms();
        let tpl_id: String = conn
            .query_row("SELECT id FROM templates LIMIT 1", [], |r| r.get(0))
            .unwrap();
        let paper_id = new_id();
        let proj_id = new_id();
        let aid = new_id();

        conn.execute(
            "INSERT INTO papers (id, title_norm, title, created_at, updated_at) VALUES (?1, 'v1 paper', 'V1 Paper', ?2, ?2)",
            rusqlite::params![paper_id, now],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO projects (id, name, source_mode, template_id, template_version, created_at, updated_at)
             VALUES (?1, 'Legacy V1 Project', 'local_import', ?2, 1, ?3, ?3)",
            rusqlite::params![proj_id, tpl_id, now],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO analysis_results (id, paper_id, project_id, template_id, template_version, model_id, status, attempts, structured_json, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, 1, 'm1', 'succeeded', 1, '{\"core_conclusion\":\"Legacy conclusion\"}', ?5, ?5)",
            rusqlite::params![aid, paper_id, proj_id, tpl_id, now],
        )
        .unwrap();

        // Also seed a legacy H1 manual row (`provider_id='manual', status='succeeded'`) and a legacy H4 download-paused project
        let manual_aid = new_id();
        conn.execute(
            "INSERT INTO analysis_results (id, paper_id, project_id, template_id, template_version, provider_id, model_id, status, attempts, edited_json, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, 1, 'manual', 'manual', 'succeeded', 0, '{\"core_conclusion\":\"manual\"}', ?5, ?5)",
            rusqlite::params![manual_aid, paper_id, proj_id, tpl_id, now],
        )
        .unwrap();
        let pp_id = new_id();
        conn.execute(
            "INSERT INTO project_papers (id, project_id, paper_id, active_analysis_id, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
            rusqlite::params![pp_id, proj_id, paper_id, aid, now],
        )
        .unwrap();
        conn.execute(
            "UPDATE projects SET status = 'paused', pause_reason = 'user_cancelled_download' WHERE id = ?1",
            rusqlite::params![proj_id],
        )
        .unwrap();

        // Run v1 -> v3 upgrade
        let ver1 = migrations::run_migrations(&mut conn).unwrap();
        assert_eq!(ver1, LATEST_SCHEMA_VERSION);

        // Re-run must be 100% idempotent
        let ver2 = migrations::run_migrations(&mut conn).unwrap();
        assert_eq!(ver2, LATEST_SCHEMA_VERSION);

        // Foreign keys must be re-enabled and 100% intact after table rebuild
        let fk: i64 = conn.query_row("PRAGMA foreign_keys;", [], |r| r.get(0)).unwrap();
        assert_eq!(fk, 1);
        let fk_violations: usize = conn
            .prepare("PRAGMA foreign_key_check;")
            .unwrap()
            .query_map([], |_| Ok(()))
            .unwrap()
            .count();
        assert_eq!(fk_violations, 0);

        // Verify old data preserved + new columns default cleanly
        let [structured, t_zh, a_zh, et_zh, ea_zh]: [Option<String>; 5] = conn
            .query_row(
                "SELECT structured_json, title_zh, abstract_zh, edited_title_zh, edited_abstract_zh FROM analysis_results WHERE id = ?1",
                rusqlite::params![aid],
                |r| Ok([r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?]),
            )
            .unwrap();
        assert_eq!(
            structured.as_deref(),
            Some("{\"core_conclusion\":\"Legacy conclusion\"}")
        );
        assert!(t_zh.is_none() && a_zh.is_none() && et_zh.is_none() && ea_zh.is_none());

        // Legacy manual row healed to 'manual_only'
        let manual_status: String = conn
            .query_row(
                "SELECT status FROM analysis_results WHERE id = ?1",
                rusqlite::params![manual_aid],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(manual_status, "manual_only");

        // Legacy download-cancelled project healed to 'idle' with NULL pause_reason
        let (proj_status, proj_reason): (String, Option<String>) = conn
            .query_row(
                "SELECT status, pause_reason FROM projects WHERE id = ?1",
                rusqlite::params![proj_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(proj_status, "idle");
        assert!(proj_reason.is_none());

        let inc_trans: i64 = conn
            .query_row(
                "SELECT include_translation FROM projects WHERE id = ?1",
                rusqlite::params![proj_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(inc_trans, 1);

        // P2-8: Verify project_papers.active_analysis_id survived DROP/RENAME intact
        let surviving_aid: Option<String> = conn
            .query_row(
                "SELECT active_analysis_id FROM project_papers WHERE id = ?1",
                rusqlite::params![pp_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(surviving_aid.as_deref(), Some(aid.as_str()));

        let settings = repo::load_app_settings(&conn, false, false).unwrap();
        assert!(settings.include_translation_in_analysis);
        assert!(!settings.enable_screening_mode);
    }

    #[test]
    fn v2_to_v3_migration_preserves_translations_fk_and_unbinds_dirty_cross_project_manual_only() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();

        // Construct a genuine v2 database (001 + 002)
        conn.execute_batch(include_str!("migrations/001_initial_schema.sql"))
            .unwrap();
        conn.execute_batch(include_str!("migrations/002_translation_fields.sql"))
            .unwrap();
        conn.pragma_update(None, "user_version", 2_i64).unwrap();
        seeds::seed_builtin_templates(&mut conn).unwrap();

        let now = now_ms();
        let tpl_id: String = conn
            .query_row(
                "SELECT id FROM templates WHERE slug = 'general-abstract-reading' LIMIT 1",
                [],
                |r| r.get(0),
            )
            .unwrap();

        let paper_ai = new_id();
        let paper_dirty = new_id();
        let proj_a = new_id();
        let proj_b = new_id();
        let aid_ai = new_id();
        let aid_manual = new_id();
        let pp_a_ai = new_id();
        let pp_a_manual = new_id();
        let pp_b_dirty = new_id();

        conn.execute(
            "INSERT INTO papers (id, title_norm, title, created_at, updated_at) VALUES (?1, 'ai paper', 'AI Paper', ?2, ?2)",
            rusqlite::params![paper_ai, now],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO papers (id, title_norm, title, created_at, updated_at) VALUES (?1, 'dirty paper', 'Dirty Paper', ?2, ?2)",
            rusqlite::params![paper_dirty, now],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO projects (id, name, source_mode, template_id, template_version, created_at, updated_at)
             VALUES (?1, 'Proj A', 'pubmed_online', ?2, 1, ?3, ?3)",
            rusqlite::params![proj_a, tpl_id, now],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO projects (id, name, source_mode, template_id, template_version, created_at, updated_at)
             VALUES (?1, 'Proj B', 'local_import', ?2, 1, ?3, ?3)",
            rusqlite::params![proj_b, tpl_id, now],
        )
        .unwrap();

        // Real v2 AI succeeded row WITH Chinese translations
        conn.execute(
            "INSERT INTO analysis_results (id, paper_id, project_id, template_id, template_version, provider_id, model_id, status, attempts, structured_json, title_zh, abstract_zh, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, 1, 'prov-1', 'deepseek-chat', 'succeeded', 1, '{\"core_conclusion\":\"AI v2 conclusion\"}', '中文标题V2', '中文摘要V2', ?5, ?5)",
            rusqlite::params![aid_ai, paper_ai, proj_a, tpl_id, now],
        )
        .unwrap();
        // Legacy H1 manual-only row mistakenly saved as 'succeeded' in v1.0.0
        conn.execute(
            "INSERT INTO analysis_results (id, paper_id, project_id, template_id, template_version, provider_id, model_id, status, attempts, edited_json, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, 1, 'manual', 'manual', 'succeeded', 0, '{\"core_conclusion\":\"A manual\"}', ?5, ?5)",
            rusqlite::params![aid_manual, paper_dirty, proj_a, tpl_id, now],
        )
        .unwrap();

        // Project A binds its own AI row & own manual row
        conn.execute(
            "INSERT INTO project_papers (id, project_id, paper_id, active_analysis_id, reused_from_cache, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, 0, ?5, ?5)",
            rusqlite::params![pp_a_ai, proj_a, paper_ai, aid_ai, now],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO project_papers (id, project_id, paper_id, active_analysis_id, reused_from_cache, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, 0, ?5, ?5)",
            rusqlite::params![pp_a_manual, proj_a, paper_dirty, aid_manual, now],
        )
        .unwrap();
        // Project B mistakenly reused Project A's legacy manual row in v1.0.0 (P1-8)
        conn.execute(
            "INSERT INTO project_papers (id, project_id, paper_id, active_analysis_id, reused_from_cache, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, 1, ?5, ?5)",
            rusqlite::params![pp_b_dirty, proj_b, paper_dirty, aid_manual, now],
        )
        .unwrap();

        // Run v2 -> v3 migration
        let final_ver = migrations::run_migrations(&mut conn).unwrap();
        assert_eq!(final_ver, LATEST_SCHEMA_VERSION);

        // 1. Project A's AI row active_analysis_id and v2 translations are 100% preserved
        let surviving_ai_aid: Option<String> = conn
            .query_row(
                "SELECT active_analysis_id FROM project_papers WHERE id = ?1",
                rusqlite::params![pp_a_ai],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(surviving_ai_aid.as_deref(), Some(aid_ai.as_str()));

        let (title_zh, abstract_zh): (Option<String>, Option<String>) = conn
            .query_row(
                "SELECT title_zh, abstract_zh FROM analysis_results WHERE id = ?1",
                rusqlite::params![aid_ai],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(title_zh.as_deref(), Some("中文标题V2"));
        assert_eq!(abstract_zh.as_deref(), Some("中文摘要V2"));

        // 2. Project A keeps its own manual_only row
        let own_manual_aid: Option<String> = conn
            .query_row(
                "SELECT active_analysis_id FROM project_papers WHERE id = ?1",
                rusqlite::params![pp_a_manual],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(own_manual_aid.as_deref(), Some(aid_manual.as_str()));

        // 3. P1-8: Project B's dirty cross-project manual_only link is cleanly unbound!
        let (dirty_aid, dirty_reused): (Option<String>, i64) = conn
            .query_row(
                "SELECT active_analysis_id, reused_from_cache FROM project_papers WHERE id = ?1",
                rusqlite::params![pp_b_dirty],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert!(dirty_aid.is_none());
        assert_eq!(dirty_reused, 0);
    }
}
