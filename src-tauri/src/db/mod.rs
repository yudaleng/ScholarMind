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
}
