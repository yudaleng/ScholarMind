-- ScholarMind Desktop v1.0 Initial Sync-Friendly Schema
-- All primary keys use UUIDv7 strings; timestamps use UTC epoch milliseconds.
-- Zero secrets or API keys are ever persisted in SQLite.

CREATE TABLE IF NOT EXISTS papers (
    id TEXT PRIMARY KEY,
    canonical_pmid TEXT,
    canonical_doi TEXT,
    title_norm TEXT NOT NULL,
    title TEXT NOT NULL,
    authors_json TEXT NOT NULL DEFAULT '[]',
    journal_full TEXT,
    journal_abbr TEXT,
    publication_year INTEGER,
    doi TEXT,
    pmid TEXT,
    keywords_json TEXT NOT NULL DEFAULT '[]',
    abstract_text TEXT,
    extra_fields_json TEXT NOT NULL DEFAULT '{}',
    raw_records_json TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_papers_canonical_pmid
    ON papers (canonical_pmid)
    WHERE canonical_pmid IS NOT NULL AND deleted_at IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_papers_canonical_doi
    ON papers (canonical_doi)
    WHERE canonical_doi IS NOT NULL AND deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_papers_title_norm
    ON papers (title_norm)
    WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_papers_year
    ON papers (publication_year)
    WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS templates (
    id TEXT PRIMARY KEY,
    slug TEXT NOT NULL,
    name TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    is_builtin INTEGER NOT NULL DEFAULT 0,
    description TEXT NOT NULL DEFAULT '',
    output_language TEXT NOT NULL DEFAULT 'zh-CN',
    fields_json TEXT NOT NULL DEFAULT '[]',
    custom_instructions TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER,
    UNIQUE (slug, version)
);

CREATE INDEX IF NOT EXISTS idx_templates_active
    ON templates (is_builtin DESC, updated_at DESC)
    WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    source_mode TEXT NOT NULL DEFAULT 'pubmed_online'
        CHECK (source_mode IN ('pubmed_online', 'local_import', 'mixed')),
    query_question TEXT,
    ai_generated_query TEXT,
    executed_query TEXT,
    pubmed_hit_count INTEGER,
    download_limit INTEGER NOT NULL DEFAULT 20,
    template_id TEXT REFERENCES templates(id) ON DELETE SET NULL,
    template_version INTEGER,
    selected_metrics_json TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'idle'
        CHECK (status IN ('idle', 'downloading', 'running', 'paused', 'completed', 'failed')),
    pause_reason TEXT,
    total_prompt_tokens INTEGER NOT NULL DEFAULT 0,
    total_completion_tokens INTEGER NOT NULL DEFAULT 0,
    estimated_cost_usd REAL NOT NULL DEFAULT 0.0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_projects_active
    ON projects (updated_at DESC)
    WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS analysis_results (
    id TEXT PRIMARY KEY,
    paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
    project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
    template_id TEXT NOT NULL REFERENCES templates(id) ON DELETE CASCADE,
    template_version INTEGER NOT NULL,
    provider_id TEXT,
    model_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'running', 'succeeded', 'failed', 'unknown_billed')),
    attempts INTEGER NOT NULL DEFAULT 0,
    raw_response TEXT,
    structured_json TEXT,
    edited_json TEXT,
    prompt_tokens INTEGER NOT NULL DEFAULT 0,
    completion_tokens INTEGER NOT NULL DEFAULT 0,
    estimated_cost_usd REAL NOT NULL DEFAULT 0.0,
    error_code TEXT,
    error_message TEXT,
    next_retry_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_analysis_cache_lookup
    ON analysis_results (paper_id, template_id, template_version, status, updated_at DESC)
    WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_analysis_project_status
    ON analysis_results (project_id, status)
    WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS project_papers (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
    source_type TEXT NOT NULL DEFAULT 'pubmed_online',
    source_file TEXT,
    screening_status TEXT NOT NULL DEFAULT 'unreviewed'
        CHECK (screening_status IN ('unreviewed', 'include', 'exclude', 'maybe')),
    screening_note TEXT,
    active_analysis_id TEXT REFERENCES analysis_results(id) ON DELETE SET NULL,
    reused_from_cache INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER,
    UNIQUE (project_id, paper_id)
);

CREATE INDEX IF NOT EXISTS idx_project_papers_project
    ON project_papers (project_id, screening_status)
    WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS journal_metrics_cache (
    journal_norm TEXT PRIMARY KEY,
    journal_raw TEXT NOT NULL,
    issn TEXT,
    official_rank_json TEXT,
    custom_rank_json TEXT,
    metrics_json TEXT NOT NULL DEFAULT '{}',
    fetched_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_journal_metrics_expires
    ON journal_metrics_cache (expires_at);

CREATE TABLE IF NOT EXISTS providers (
    id TEXT PRIMARY KEY,
    preset TEXT NOT NULL,
    name TEXT NOT NULL,
    base_url TEXT NOT NULL,
    supports_models_api INTEGER NOT NULL DEFAULT 1,
    enabled_models_json TEXT NOT NULL DEFAULT '[]',
    manual_models_json TEXT NOT NULL DEFAULT '[]',
    model_pricing_json TEXT NOT NULL DEFAULT '{}',
    is_enabled INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_providers_active
    ON providers (sort_order ASC, created_at ASC)
    WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);
