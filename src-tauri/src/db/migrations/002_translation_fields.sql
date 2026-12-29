-- ScholarMind Desktop v2 Migration: Title & Abstract Translation Fields
-- Idempotent upgrade from v1 SQLite schema:
--   1. Adds AI-generated and CoW user-edited Chinese translation columns to `analysis_results`.
--   2. Adds per-project `include_translation` toggle to `projects` (default enabled = 1).
--   3. Seeds default global `include_translation_in_analysis = true` into `app_settings`.

ALTER TABLE analysis_results ADD COLUMN title_zh TEXT;
ALTER TABLE analysis_results ADD COLUMN abstract_zh TEXT;
ALTER TABLE analysis_results ADD COLUMN edited_title_zh TEXT;
ALTER TABLE analysis_results ADD COLUMN edited_abstract_zh TEXT;

ALTER TABLE projects ADD COLUMN include_translation INTEGER NOT NULL DEFAULT 1;

INSERT OR IGNORE INTO app_settings (key, value_json, updated_at)
VALUES ('include_translation_in_analysis', 'true', CAST(strftime('%s', 'now') AS INTEGER) * 1000);
