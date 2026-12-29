use std::collections::{BTreeMap, HashMap};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{de::DeserializeOwned, Serialize};

use crate::db::{new_id, now_ms};
use crate::error::{AppError, AppResult};
use crate::models::{
    AppSettings, DatabaseCounts, ModelPricing, ModelSlot, ProviderRecord, SecretBackendPreference,
    TemplateDto, TemplateField,
};

const KEY_QUERY_SLOT: &str = "query_generation_slot";
const KEY_BATCH_SLOT: &str = "batch_analysis_slot";
const KEY_PUBMED_EMAIL: &str = "pubmed_email";
const KEY_PUBMED_TOOL: &str = "pubmed_tool";
const KEY_CONCURRENCY: &str = "default_concurrency";
const KEY_TIMEOUT_SECS: &str = "default_timeout_secs";
const KEY_DOWNLOAD_LIMIT: &str = "default_download_limit";
const KEY_DISABLE_THINKING: &str = "disable_thinking_for_reasoning_models";
const KEY_INCLUDE_TRANSLATION: &str = "include_translation_in_analysis";
const KEY_ENABLE_SCREENING_MODE: &str = "enable_screening_mode";
const KEY_THEME: &str = "theme";
const KEY_LANGUAGE: &str = "language";
const KEY_ONBOARDING_COMPLETED: &str = "onboarding_completed";
const KEY_AUTO_CHECK_UPDATES: &str = "auto_check_updates";
const KEY_UPDATE_FEED_URL: &str = "update_feed_url";
const KEY_LAST_UPDATE_CHECK_AT: &str = "last_update_check_at";
const KEY_SECRET_BACKEND_PREF: &str = "secret_backend_preference";

pub fn get_setting<T: DeserializeOwned>(conn: &Connection, key: &str) -> AppResult<Option<T>> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT value_json FROM app_settings WHERE key = ?1",
            params![key],
            |row| row.get(0),
        )
        .optional()?;
    match raw {
        Some(json) => Ok(Some(serde_json::from_str(&json)?)),
        None => Ok(None),
    }
}

pub fn set_setting<T: Serialize>(conn: &Connection, key: &str, value: &T) -> AppResult<()> {
    let json = serde_json::to_string(value)?;
    let now = now_ms();
    conn.execute(
        r#"
        INSERT INTO app_settings (key, value_json, updated_at)
        VALUES (?1, ?2, ?3)
        ON CONFLICT(key) DO UPDATE SET
            value_json = excluded.value_json,
            updated_at = excluded.updated_at
        "#,
        params![key, json, now],
    )?;
    Ok(())
}

pub fn get_secret_backend_preference(conn: &Connection) -> AppResult<SecretBackendPreference> {
    Ok(get_setting(conn, KEY_SECRET_BACKEND_PREF)?.unwrap_or_default())
}

pub fn set_secret_backend_preference(
    conn: &Connection,
    pref: SecretBackendPreference,
) -> AppResult<()> {
    set_setting(conn, KEY_SECRET_BACKEND_PREF, &pref)
}

pub fn load_app_settings(
    conn: &Connection,
    has_ncbi_api_key: bool,
    has_easyscholar_key: bool,
) -> AppResult<AppSettings> {
    let mut settings = AppSettings {
        has_ncbi_api_key,
        has_easyscholar_key,
        ..AppSettings::default()
    };

    if let Some(slot) = get_setting::<Option<ModelSlot>>(conn, KEY_QUERY_SLOT)? {
        settings.query_generation_slot = slot;
    }
    if let Some(slot) = get_setting::<Option<ModelSlot>>(conn, KEY_BATCH_SLOT)? {
        settings.batch_analysis_slot = slot;
    }
    if let Some(v) = get_setting::<String>(conn, KEY_PUBMED_EMAIL)? {
        settings.pubmed_email = v;
    }
    if let Some(v) = get_setting::<String>(conn, KEY_PUBMED_TOOL)? {
        if !v.trim().is_empty() {
            settings.pubmed_tool = v;
        }
    }
    if let Some(v) = get_setting::<u32>(conn, KEY_CONCURRENCY)? {
        settings.default_concurrency = v.clamp(1, 10);
    }
    if let Some(v) = get_setting::<u32>(conn, KEY_TIMEOUT_SECS)? {
        settings.default_timeout_secs = v.clamp(15, 600);
    }
    if let Some(v) = get_setting::<u32>(conn, KEY_DOWNLOAD_LIMIT)? {
        settings.default_download_limit = v.clamp(1, 5000);
    }
    if let Some(v) = get_setting::<bool>(conn, KEY_DISABLE_THINKING)? {
        settings.disable_thinking_for_reasoning_models = v;
    }
    if let Some(v) = get_setting::<bool>(conn, KEY_INCLUDE_TRANSLATION)? {
        settings.include_translation_in_analysis = v;
    }
    if let Some(v) = get_setting::<bool>(conn, KEY_ENABLE_SCREENING_MODE)? {
        settings.enable_screening_mode = v;
    }
    if let Some(v) = get_setting::<String>(conn, KEY_THEME)? {
        settings.theme = v;
    }
    if let Some(v) = get_setting::<String>(conn, KEY_LANGUAGE)? {
        settings.language = v;
    }
    if let Some(v) = get_setting::<bool>(conn, KEY_ONBOARDING_COMPLETED)? {
        settings.onboarding_completed = v;
    }
    if let Some(v) = get_setting::<bool>(conn, KEY_AUTO_CHECK_UPDATES)? {
        settings.auto_check_updates = v;
    }
    if let Some(v) = get_setting::<String>(conn, KEY_UPDATE_FEED_URL)? {
        settings.update_feed_url = v;
    }
    if let Some(v) = get_setting::<Option<i64>>(conn, KEY_LAST_UPDATE_CHECK_AT)? {
        settings.last_update_check_at = v;
    }

    Ok(settings)
}

pub fn record_last_update_check_at(conn: &Connection, timestamp_ms: i64) -> AppResult<()> {
    set_setting(conn, KEY_LAST_UPDATE_CHECK_AT, &Some(timestamp_ms))
}

pub struct SettingsPatch {
    pub query_generation_slot: Option<Option<ModelSlot>>,
    pub batch_analysis_slot: Option<Option<ModelSlot>>,
    pub pubmed_email: Option<String>,
    pub pubmed_tool: Option<String>,
    pub default_concurrency: Option<u32>,
    pub default_timeout_secs: Option<u32>,
    pub default_download_limit: Option<u32>,
    pub disable_thinking_for_reasoning_models: Option<bool>,
    pub include_translation_in_analysis: Option<bool>,
    pub enable_screening_mode: Option<bool>,
    pub theme: Option<String>,
    pub language: Option<String>,
    pub onboarding_completed: Option<bool>,
    pub auto_check_updates: Option<bool>,
    pub update_feed_url: Option<String>,
}

pub fn save_app_settings_patch(conn: &mut Connection, patch: SettingsPatch) -> AppResult<()> {
    let tx = conn.transaction()?;
    if let Some(slot) = patch.query_generation_slot {
        set_setting(&tx, KEY_QUERY_SLOT, &slot)?;
    }
    if let Some(slot) = patch.batch_analysis_slot {
        set_setting(&tx, KEY_BATCH_SLOT, &slot)?;
    }
    if let Some(email) = patch.pubmed_email {
        set_setting(&tx, KEY_PUBMED_EMAIL, &email.trim().to_string())?;
    }
    if let Some(tool) = patch.pubmed_tool {
        let cleaned = tool.trim();
        let value = if cleaned.is_empty() {
            "ScholarMind".to_string()
        } else {
            cleaned.to_string()
        };
        set_setting(&tx, KEY_PUBMED_TOOL, &value)?;
    }
    if let Some(concurrency) = patch.default_concurrency {
        set_setting(&tx, KEY_CONCURRENCY, &concurrency.clamp(1, 10))?;
    }
    if let Some(timeout) = patch.default_timeout_secs {
        set_setting(&tx, KEY_TIMEOUT_SECS, &timeout.clamp(15, 600))?;
    }
    if let Some(limit) = patch.default_download_limit {
        set_setting(&tx, KEY_DOWNLOAD_LIMIT, &limit.clamp(1, 5000))?;
    }
    if let Some(disable_thinking) = patch.disable_thinking_for_reasoning_models {
        set_setting(&tx, KEY_DISABLE_THINKING, &disable_thinking)?;
    }
    if let Some(include_translation) = patch.include_translation_in_analysis {
        set_setting(&tx, KEY_INCLUDE_TRANSLATION, &include_translation)?;
    }
    if let Some(enable_screening) = patch.enable_screening_mode {
        set_setting(&tx, KEY_ENABLE_SCREENING_MODE, &enable_screening)?;
    }
    if let Some(theme) = patch.theme {
        let normalized = match theme.as_str() {
            "light" | "dark" | "system" => theme,
            _ => {
                return Err(AppError::Validation(
                    "主题仅支持 light、dark 或 system".into(),
                ))
            }
        };
        set_setting(&tx, KEY_THEME, &normalized)?;
    }
    if let Some(language) = patch.language {
        let normalized = match language.as_str() {
            "zh-CN" | "en-US" => language,
            _ => {
                return Err(AppError::Validation(
                    "语言仅支持 zh-CN 或 en-US".into(),
                ))
            }
        };
        set_setting(&tx, KEY_LANGUAGE, &normalized)?;
    }
    if let Some(done) = patch.onboarding_completed {
        set_setting(&tx, KEY_ONBOARDING_COMPLETED, &done)?;
    }
    if let Some(auto_check) = patch.auto_check_updates {
        set_setting(&tx, KEY_AUTO_CHECK_UPDATES, &auto_check)?;
    }
    if let Some(feed_url) = patch.update_feed_url {
        let trimmed = feed_url.trim().to_string();
        if !trimmed.is_empty()
            && !trimmed.starts_with("https://")
            && !trimmed.starts_with("http://127.0.0.1")
            && !trimmed.starts_with("http://localhost")
        {
            return Err(AppError::Validation(
                "更新源地址必须以 https:// 开头（本机测试允许 http://127.0.0.1 或 http://localhost）"
                    .into(),
            ));
        }
        set_setting(&tx, KEY_UPDATE_FEED_URL, &trimmed)?;
    }
    tx.commit()?;
    Ok(())
}

pub fn list_providers(conn: &Connection) -> AppResult<Vec<ProviderRecord>> {
    let mut stmt = conn.prepare(
        r#"
        SELECT id, preset, name, base_url, supports_models_api,
               enabled_models_json, manual_models_json, model_pricing_json,
               is_enabled, sort_order, created_at, updated_at
        FROM providers
        WHERE deleted_at IS NULL
        ORDER BY sort_order ASC, created_at ASC
        "#,
    )?;

    let rows = stmt.query_map([], map_provider_row)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn get_provider(conn: &Connection, id: &str) -> AppResult<Option<ProviderRecord>> {
    conn.query_row(
        r#"
        SELECT id, preset, name, base_url, supports_models_api,
               enabled_models_json, manual_models_json, model_pricing_json,
               is_enabled, sort_order, created_at, updated_at
        FROM providers
        WHERE id = ?1 AND deleted_at IS NULL
        "#,
        params![id],
        map_provider_row,
    )
    .optional()
    .map_err(Into::into)
}

fn map_provider_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<ProviderRecord> {
    let enabled_json: String = row.get(5)?;
    let manual_json: String = row.get(6)?;
    let pricing_json: String = row.get(7)?;

    let enabled_models: Vec<String> = serde_json::from_str(&enabled_json).unwrap_or_default();
    let manual_models: Vec<String> = serde_json::from_str(&manual_json).unwrap_or_default();
    let model_pricing: HashMap<String, ModelPricing> =
        serde_json::from_str(&pricing_json).unwrap_or_default();

    Ok(ProviderRecord {
        id: row.get(0)?,
        preset: row.get(1)?,
        name: row.get(2)?,
        base_url: row.get(3)?,
        supports_models_api: row.get::<_, i64>(4)? != 0,
        enabled_models,
        manual_models,
        model_pricing,
        is_enabled: row.get::<_, i64>(8)? != 0,
        sort_order: row.get(9)?,
        created_at: row.get(10)?,
        updated_at: row.get(11)?,
    })
}

pub struct UpsertProviderParams {
    pub id: Option<String>,
    pub preset: String,
    pub name: String,
    pub base_url: String,
    pub supports_models_api: bool,
    pub enabled_models: Vec<String>,
    pub manual_models: Vec<String>,
    pub model_pricing: HashMap<String, ModelPricing>,
    pub is_enabled: bool,
    pub sort_order: Option<i64>,
}

pub fn upsert_provider(
    conn: &mut Connection,
    input: UpsertProviderParams,
) -> AppResult<ProviderRecord> {
    let now = now_ms();
    let enabled_json = serde_json::to_string(&input.enabled_models)?;
    let manual_json = serde_json::to_string(&input.manual_models)?;
    let pricing_json = serde_json::to_string(&input.model_pricing)?;

    let tx = conn.transaction()?;

    let id = match input.id {
        Some(existing_id) if !existing_id.trim().is_empty() => {
            let exists: Option<i64> = tx
                .query_row(
                    "SELECT sort_order FROM providers WHERE id = ?1 AND deleted_at IS NULL",
                    params![existing_id],
                    |row| row.get(0),
                )
                .optional()?;

            if let Some(current_order) = exists {
                let order = input.sort_order.unwrap_or(current_order);
                tx.execute(
                    r#"
                    UPDATE providers
                    SET preset = ?2,
                        name = ?3,
                        base_url = ?4,
                        supports_models_api = ?5,
                        enabled_models_json = ?6,
                        manual_models_json = ?7,
                        model_pricing_json = ?8,
                        is_enabled = ?9,
                        sort_order = ?10,
                        updated_at = ?11
                    WHERE id = ?1
                    "#,
                    params![
                        existing_id,
                        input.preset,
                        input.name,
                        input.base_url,
                        i64::from(input.supports_models_api),
                        enabled_json,
                        manual_json,
                        pricing_json,
                        i64::from(input.is_enabled),
                        order,
                        now,
                    ],
                )?;
                existing_id
            } else {
                return Err(AppError::NotFound(format!(
                    "未找到 ID 为 {existing_id} 的接入商"
                )));
            }
        }
        _ => {
            let next_order: i64 = match input.sort_order {
                Some(order) => order,
                None => tx.query_row(
                    "SELECT COALESCE(MAX(sort_order) + 1, 0) FROM providers WHERE deleted_at IS NULL",
                    [],
                    |row| row.get(0),
                )?,
            };
            let id = new_id();
            tx.execute(
                r#"
                INSERT INTO providers (
                    id, preset, name, base_url, supports_models_api,
                    enabled_models_json, manual_models_json, model_pricing_json,
                    is_enabled, sort_order, created_at, updated_at, deleted_at
                )
                VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11, NULL)
                "#,
                params![
                    id,
                    input.preset,
                    input.name,
                    input.base_url,
                    i64::from(input.supports_models_api),
                    enabled_json,
                    manual_json,
                    pricing_json,
                    i64::from(input.is_enabled),
                    next_order,
                    now,
                ],
            )?;
            id
        }
    };

    tx.commit()?;
    get_provider(conn, &id)?
        .ok_or_else(|| AppError::Internal("保存接入商后无法重新读取记录".into()))
}

pub fn soft_delete_provider(conn: &mut Connection, id: &str) -> AppResult<()> {
    let now = now_ms();
    let tx = conn.transaction()?;
    let affected = tx.execute(
        "UPDATE providers SET deleted_at = ?2, updated_at = ?2 WHERE id = ?1 AND deleted_at IS NULL",
        params![id, now],
    )?;
    if affected == 0 {
        return Err(AppError::NotFound(format!("未找到接入商 {id}")));
    }

    // Clear model slots referencing the deleted provider so settings remain consistent.
    if let Some(Some(slot)) = get_setting::<Option<ModelSlot>>(&tx, KEY_QUERY_SLOT)? {
        if slot.provider_id == id {
            let empty: Option<ModelSlot> = None;
            set_setting(&tx, KEY_QUERY_SLOT, &empty)?;
        }
    }
    if let Some(Some(slot)) = get_setting::<Option<ModelSlot>>(&tx, KEY_BATCH_SLOT)? {
        if slot.provider_id == id {
            let empty: Option<ModelSlot> = None;
            set_setting(&tx, KEY_BATCH_SLOT, &empty)?;
        }
    }

    tx.commit()?;
    Ok(())
}

pub fn list_templates(conn: &Connection) -> AppResult<Vec<TemplateDto>> {
    let mut stmt = conn.prepare(
        r#"
        SELECT id, slug, name, version, is_builtin, description,
               output_language, fields_json, custom_instructions,
               created_at, updated_at
        FROM templates
        WHERE deleted_at IS NULL
        ORDER BY is_builtin DESC, created_at ASC
        "#,
    )?;

    let rows = stmt.query_map([], |row| {
        let fields_json: String = row.get(7)?;
        let fields: Vec<TemplateField> = serde_json::from_str(&fields_json).unwrap_or_default();
        Ok(TemplateDto {
            id: row.get(0)?,
            slug: row.get(1)?,
            name: row.get(2)?,
            version: row.get(3)?,
            is_builtin: row.get::<_, i64>(4)? != 0,
            is_deleted: false,
            description: row.get(5)?,
            output_language: row.get(6)?,
            fields,
            custom_instructions: row.get(8)?,
            created_at: row.get(9)?,
            updated_at: row.get(10)?,
        })
    })?;

    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn get_database_counts(conn: &Connection) -> AppResult<DatabaseCounts> {
    let papers: i64 = conn.query_row(
        "SELECT COUNT(*) FROM papers WHERE deleted_at IS NULL",
        [],
        |r| r.get(0),
    )?;
    let projects: i64 = conn.query_row(
        "SELECT COUNT(*) FROM projects WHERE deleted_at IS NULL",
        [],
        |r| r.get(0),
    )?;
    let templates: i64 = conn.query_row(
        "SELECT COUNT(*) FROM templates WHERE deleted_at IS NULL",
        [],
        |r| r.get(0),
    )?;
    let providers: i64 = conn.query_row(
        "SELECT COUNT(*) FROM providers WHERE deleted_at IS NULL",
        [],
        |r| r.get(0),
    )?;

    Ok(DatabaseCounts {
        papers,
        projects,
        templates,
        providers,
    })
}

/// M13: Uniform guard ensuring a configured provider is currently enabled before any LLM call.
pub fn ensure_provider_enabled(provider: &ProviderRecord, context: &str) -> AppResult<()> {
    if !provider.is_enabled {
        return Err(AppError::Validation(format!(
            "接入商「{}」已停用，无法{context}；请先在「设置 → AI 接入商」中启用或切换其他接入商",
            provider.name
        )));
    }
    Ok(())
}

/// H1 + L1: Authoritative cross-project AI cache lookup shared across `dedup`, `projects`, and `batch`.
/// Strictly excludes manual-only rows (`status != 'succeeded'` or `provider_id = 'manual'` / `model_id = 'manual'`)
/// and prefers rows that already carry AI translations (`has_trans DESC, updated_at DESC`).
pub fn find_reusable_ai_analysis(
    conn: &Connection,
    paper_id: &str,
    template_id: &str,
    template_version: i64,
) -> AppResult<Option<(String, bool)>> {
    conn.query_row(
        r#"
        SELECT
            id,
            CASE
                WHEN (title_zh IS NOT NULL AND TRIM(title_zh) != '')
                  OR (abstract_zh IS NOT NULL AND TRIM(abstract_zh) != '')
                THEN 1 ELSE 0
            END AS has_trans
        FROM analysis_results
        WHERE paper_id = ?1
          AND template_id = ?2
          AND template_version = ?3
          AND status = 'succeeded'
          AND COALESCE(provider_id, '') != 'manual'
          AND COALESCE(model_id, '') != 'manual'
          AND deleted_at IS NULL
        ORDER BY has_trans DESC, updated_at DESC
        LIMIT 1
        "#,
        params![paper_id, template_id, template_version],
        |r| Ok((r.get(0)?, r.get::<_, i64>(1)? != 0)),
    )
    .optional()
    .map_err(Into::into)
}

/// M11: Computes per-currency cumulative AI analysis cost for a project, avoiding blind
/// CNY + USD summation when multiple providers/currencies are used in the same project.
pub fn compute_project_cost_by_currency(
    conn: &Connection,
    project_id: &str,
) -> AppResult<BTreeMap<String, f64>> {
    let mut provider_cache: HashMap<String, Option<ProviderRecord>> = HashMap::new();
    let mut stmt = conn.prepare(
        r#"
        SELECT provider_id, model_id, estimated_cost_usd, cost_currency
        FROM analysis_results
        WHERE project_id = ?1
          AND status = 'succeeded'
          AND COALESCE(provider_id, '') != 'manual'
          AND deleted_at IS NULL
          AND estimated_cost_usd > 0
        "#,
    )?;

    let rows = stmt.query_map(params![project_id], |r| {
        Ok((
            r.get::<_, Option<String>>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, f64>(2)?,
            r.get::<_, Option<String>>(3)?,
        ))
    })?;

    let mut totals: BTreeMap<String, f64> = BTreeMap::new();
    for row in rows {
        let (provider_id, model_id, cost, stored_currency) = row?;
        if cost <= 0.0 || !cost.is_finite() {
            continue;
        }
        let currency = if let Some(c) = stored_currency
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            c.to_ascii_uppercase()
        } else if let Some(pid) = provider_id.as_deref().filter(|s| !s.is_empty()) {
            if !provider_cache.contains_key(pid) {
                let loaded = get_provider(conn, pid)?;
                provider_cache.insert(pid.to_string(), loaded);
            }
            if let Some(Some(prov)) = provider_cache.get(pid) {
                if let Some(pricing) = prov
                    .model_pricing
                    .get(&model_id)
                    .or_else(|| prov.model_pricing.get(&model_id.to_ascii_lowercase()))
                {
                    pricing.currency.to_ascii_uppercase()
                } else if matches!(
                    prov.preset.as_str(),
                    "siliconflow" | "deepseek" | "zhipu" | "dashscope" | "moonshot" | "volcengine"
                ) {
                    "CNY".to_string()
                } else {
                    "USD".to_string()
                }
            } else {
                "USD".to_string()
            }
        } else {
            "USD".to_string()
        };
        *totals.entry(currency).or_insert(0.0) += cost;
    }

    Ok(totals)
}
