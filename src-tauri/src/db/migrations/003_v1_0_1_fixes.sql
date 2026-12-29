-- ScholarMind Desktop v3 Migration (v1.0.1):
--   1. Rebuilds `analysis_results` to allow `status = 'manual_only'` (H1) and adds `cost_currency` (M11).
--   2. Automatically heals any legacy manual-only rows (`provider_id = 'manual' AND status = 'succeeded'`) -> `'manual_only'`.
--   3. Heals legacy projects stuck in `status = 'paused'` solely due to PubMed download cancellation/restart -> `'idle'` (H4).
--   4. Seeds `enable_screening_mode = false` in `app_settings` (optional screening mode, off by default).

CREATE TABLE analysis_results_v3 (
    id TEXT PRIMARY KEY,
    paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
    project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
    template_id TEXT NOT NULL REFERENCES templates(id) ON DELETE CASCADE,
    template_version INTEGER NOT NULL,
    provider_id TEXT,
    model_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'running', 'succeeded', 'failed', 'unknown_billed', 'manual_only')),
    attempts INTEGER NOT NULL DEFAULT 0,
    raw_response TEXT,
    structured_json TEXT,
    edited_json TEXT,
    title_zh TEXT,
    abstract_zh TEXT,
    edited_title_zh TEXT,
    edited_abstract_zh TEXT,
    prompt_tokens INTEGER NOT NULL DEFAULT 0,
    completion_tokens INTEGER NOT NULL DEFAULT 0,
    estimated_cost_usd REAL NOT NULL DEFAULT 0.0,
    cost_currency TEXT,
    error_code TEXT,
    error_message TEXT,
    next_retry_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER
);

INSERT INTO analysis_results_v3 (
    id, paper_id, project_id, template_id, template_version,
    provider_id, model_id, status, attempts,
    raw_response, structured_json, edited_json,
    title_zh, abstract_zh, edited_title_zh, edited_abstract_zh,
    prompt_tokens, completion_tokens, estimated_cost_usd, cost_currency,
    error_code, error_message, next_retry_at,
    created_at, updated_at, deleted_at
)
SELECT
    id, paper_id, project_id, template_id, template_version,
    provider_id, model_id,
    CASE
        WHEN status = 'succeeded'
         AND (COALESCE(provider_id, '') = 'manual' OR COALESCE(model_id, '') = 'manual')
        THEN 'manual_only'
        ELSE status
    END,
    attempts,
    raw_response, structured_json, edited_json,
    title_zh, abstract_zh, edited_title_zh, edited_abstract_zh,
    prompt_tokens, completion_tokens, estimated_cost_usd, NULL,
    error_code, error_message, next_retry_at,
    created_at, updated_at, deleted_at
FROM analysis_results;

DROP TABLE analysis_results;
ALTER TABLE analysis_results_v3 RENAME TO analysis_results;

CREATE INDEX IF NOT EXISTS idx_analysis_cache_lookup
    ON analysis_results (paper_id, template_id, template_version, status, updated_at DESC)
    WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_analysis_project_status
    ON analysis_results (project_id, status)
    WHERE deleted_at IS NULL;

-- P1-8: Unbind legacy cross-project `project_papers` rows that mistakenly reused a foreign `manual_only` row in v1.0.0.
UPDATE project_papers
SET active_analysis_id = NULL,
    reused_from_cache = 0
WHERE active_analysis_id IN (
    SELECT id FROM analysis_results WHERE status = 'manual_only'
)
  AND (
    reused_from_cache = 1
    OR project_id != (
        SELECT COALESCE(ar.project_id, '')
        FROM analysis_results ar
        WHERE ar.id = project_papers.active_analysis_id
    )
  );

UPDATE projects
SET status = 'idle',
    pause_reason = NULL
WHERE status = 'paused'
  AND pause_reason IN ('user_cancelled_download', 'app_restarted_during_download');

INSERT OR IGNORE INTO app_settings (key, value_json, updated_at)
VALUES ('enable_screening_mode', 'false', CAST(strftime('%s', 'now') AS INTEGER) * 1000);
