use rusqlite::Connection;

use crate::error::AppResult;

struct Migration {
    version: i64,
    name: &'static str,
    sql: &'static str,
}

const MIGRATIONS: &[Migration] = &[
    Migration {
        version: 1,
        name: "001_initial_schema",
        sql: include_str!("migrations/001_initial_schema.sql"),
    },
    Migration {
        version: 2,
        name: "002_translation_fields",
        sql: include_str!("migrations/002_translation_fields.sql"),
    },
];

pub const LATEST_SCHEMA_VERSION: i64 = 2;

pub fn current_version(conn: &Connection) -> AppResult<i64> {
    let version: i64 = conn.query_row("PRAGMA user_version;", [], |row| row.get(0))?;
    Ok(version)
}

pub fn run_migrations(conn: &mut Connection) -> AppResult<i64> {
    let mut version = current_version(conn)?;
    for migration in MIGRATIONS {
        if version < migration.version {
            log::info!(
                "Applying database migration v{}: {}",
                migration.version,
                migration.name
            );
            let tx = conn.transaction()?;
            tx.execute_batch(migration.sql)?;
            tx.pragma_update(None, "user_version", migration.version)?;
            tx.commit()?;
            version = migration.version;
        }
    }
    Ok(version)
}
