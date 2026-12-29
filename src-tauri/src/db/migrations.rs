use rusqlite::Connection;

use crate::error::{AppError, AppResult};

struct Migration {
    version: i64,
    name: &'static str,
    sql: &'static str,
    disable_foreign_keys: bool,
}

const MIGRATIONS: &[Migration] = &[
    Migration {
        version: 1,
        name: "001_initial_schema",
        sql: include_str!("migrations/001_initial_schema.sql"),
        disable_foreign_keys: false,
    },
    Migration {
        version: 2,
        name: "002_translation_fields",
        sql: include_str!("migrations/002_translation_fields.sql"),
        disable_foreign_keys: false,
    },
    Migration {
        version: 3,
        name: "003_v1_0_1_fixes",
        sql: include_str!("migrations/003_v1_0_1_fixes.sql"),
        disable_foreign_keys: true,
    },
];

pub const LATEST_SCHEMA_VERSION: i64 = 3;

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
            if migration.disable_foreign_keys {
                conn.execute_batch("PRAGMA foreign_keys = OFF;")?;
            }
            let res = (|| -> AppResult<()> {
                let tx = conn.transaction()?;
                tx.execute_batch(migration.sql)?;
                // P2-8: Verify foreign key integrity before committing any table-rebuild migration
                if migration.disable_foreign_keys {
                    let mut fk_stmt = tx.prepare("PRAGMA foreign_key_check;")?;
                    let violation_count = fk_stmt.query_map([], |_| Ok(()))?.count();
                    drop(fk_stmt);
                    if violation_count > 0 {
                        return Err(AppError::Database(format!(
                            "Migration v{} ({}) failed foreign_key_check with {} violations",
                            migration.version, migration.name, violation_count
                        )));
                    }
                }
                tx.pragma_update(None, "user_version", migration.version)?;
                tx.commit()?;
                Ok(())
            })();
            if migration.disable_foreign_keys {
                let _ = conn.execute_batch("PRAGMA foreign_keys = ON;");
            }
            res?;
            version = migration.version;
        }
    }
    Ok(version)
}
