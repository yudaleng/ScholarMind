use std::collections::HashSet;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::db::{new_id, now_ms};
use crate::error::{AppError, AppResult};
use crate::models::{SaveTemplateInput, TemplateDto, TemplateField, TemplatePromptPreview};

const EXPORT_SCHEMA_VERSION: u32 = 1;

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExportedTemplatePayload {
    schema_version: u32,
    slug: Option<String>,
    name: String,
    description: String,
    output_language: String,
    fields: Vec<TemplateField>,
    custom_instructions: Option<String>,
}

pub fn list_templates(conn: &Connection, include_all_versions: bool) -> AppResult<Vec<TemplateDto>> {
    let sql = if include_all_versions {
        r#"
        SELECT id, slug, name, version, is_builtin, description,
               output_language, fields_json, custom_instructions,
               created_at, updated_at, deleted_at
        FROM templates
        WHERE deleted_at IS NULL
        ORDER BY is_builtin DESC, slug ASC, version DESC
        "#
    } else {
        r#"
        SELECT t.id, t.slug, t.name, t.version, t.is_builtin, t.description,
               t.output_language, t.fields_json, t.custom_instructions,
               t.created_at, t.updated_at, t.deleted_at
        FROM templates t
        INNER JOIN (
            SELECT slug, MAX(version) AS max_ver
            FROM templates
            WHERE deleted_at IS NULL
            GROUP BY slug
        ) latest ON latest.slug = t.slug AND latest.max_ver = t.version
        WHERE t.deleted_at IS NULL
        ORDER BY t.is_builtin DESC, t.created_at ASC
        "#
    };

    let mut stmt = conn.prepare(sql)?;
    let rows = stmt.query_map([], map_template_row)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn get_template(conn: &Connection, template_id: &str) -> AppResult<TemplateDto> {
    conn.query_row(
        r#"
        SELECT id, slug, name, version, is_builtin, description,
               output_language, fields_json, custom_instructions,
               created_at, updated_at, deleted_at
        FROM templates
        WHERE id = ?1 AND deleted_at IS NULL
        "#,
        params![template_id],
        map_template_row,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound(format!("未找到模板 {template_id}")))
}

/// M6: Loads a template by ID even if it has been soft-deleted, returning `is_deleted: true`
/// so existing projects bound to a deleted custom template retain a full read-only snapshot.
pub fn get_template_including_deleted(
    conn: &Connection,
    template_id: &str,
) -> AppResult<TemplateDto> {
    conn.query_row(
        r#"
        SELECT id, slug, name, version, is_builtin, description,
               output_language, fields_json, custom_instructions,
               created_at, updated_at, deleted_at
        FROM templates
        WHERE id = ?1
        "#,
        params![template_id],
        map_template_row,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound(format!("未找到模板 {template_id}")))
}

fn map_template_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<TemplateDto> {
    let fields_json: String = row.get(7)?;
    let fields: Vec<TemplateField> = serde_json::from_str(&fields_json).unwrap_or_default();
    let deleted_at: Option<i64> = row.get(11)?;
    Ok(TemplateDto {
        id: row.get(0)?,
        slug: row.get(1)?,
        name: row.get(2)?,
        version: row.get(3)?,
        is_builtin: row.get::<_, i64>(4)? != 0,
        is_deleted: deleted_at.is_some(),
        description: row.get(5)?,
        output_language: row.get(6)?,
        fields,
        custom_instructions: row.get(8)?,
        created_at: row.get(9)?,
        updated_at: row.get(10)?,
    })
}

fn sanitize_fields(fields: Vec<TemplateField>) -> AppResult<Vec<TemplateField>> {
    if fields.is_empty() {
        return Err(AppError::Validation("模板至少需要定义 1 个提取字段".into()));
    }
    let mut seen_keys = HashSet::new();
    let mut cleaned = Vec::with_capacity(fields.len());

    for (idx, f) in fields.into_iter().enumerate() {
        let key = f.key.trim().to_string();
        let label = f.label.trim().to_string();
        if key.is_empty() {
            return Err(AppError::Validation(format!(
                "第 {} 个字段的 JSON Key 不能为空",
                idx + 1
            )));
        }
        if !key
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
        {
            return Err(AppError::Validation(format!(
                "字段 Key「{key}」仅支持英文字母、数字、下划线或短横线"
            )));
        }
        if key.eq_ignore_ascii_case("title_zh") || key.eq_ignore_ascii_case("abstract_zh") {
            return Err(AppError::Validation(format!(
                "字段 Key「{key}」为系统内置翻译保留键，请更换其他名称"
            )));
        }
        if !seen_keys.insert(key.to_ascii_lowercase()) {
            return Err(AppError::Validation(format!(
                "字段 Key「{key}」重复，请保证每个字段 Key 唯一"
            )));
        }
        let data_type = match f.data_type.trim() {
            "text" | "number" | "boolean" | "enum" | "list" => f.data_type.trim().to_string(),
            _ => "text".to_string(),
        };
        cleaned.push(TemplateField {
            key,
            label: if label.is_empty() {
                f.key.trim().to_string()
            } else {
                label
            },
            description: f.description.trim().to_string(),
            data_type,
            required: f.required,
        });
    }

    Ok(cleaned)
}

fn slugify(raw: &str) -> String {
    let mut slug = String::new();
    let mut prev_dash = true;
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() {
            slug.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash {
            slug.push('-');
            prev_dash = true;
        }
    }
    let trimmed = slug.trim_matches('-').to_string();
    if trimmed.is_empty() {
        format!(
            "custom-{}",
            &uuid::Uuid::now_v7().simple().to_string()[..8]
        )
    } else {
        trimmed
    }
}

fn unique_custom_slug(conn: &Connection, base: &str) -> AppResult<String> {
    let base_slug = slugify(base);
    let mut candidate = base_slug.clone();
    let mut suffix = 2u32;
    loop {
        let count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM templates WHERE slug = ?1",
            params![candidate],
            |r| r.get(0),
        )?;
        if count == 0 {
            return Ok(candidate);
        }
        candidate = format!("{base_slug}-{suffix}");
        suffix += 1;
    }
}

fn is_template_referenced(conn: &Connection, template_id: &str) -> AppResult<bool> {
    let analysis_refs: i64 = conn.query_row(
        "SELECT COUNT(*) FROM analysis_results WHERE template_id = ?1 AND deleted_at IS NULL",
        params![template_id],
        |r| r.get(0),
    )?;
    if analysis_refs > 0 {
        return Ok(true);
    }
    let project_refs: i64 = conn.query_row(
        "SELECT COUNT(*) FROM projects WHERE template_id = ?1 AND deleted_at IS NULL",
        params![template_id],
        |r| r.get(0),
    )?;
    Ok(project_refs > 0)
}

/// Saves a custom template with automatic version freezing:
/// - Rejects overwriting built-in templates.
/// - If updating an existing custom template that is referenced by `analysis_results`
///   or `projects`, inserts a NEW row with `version = max_version + 1` so existing
///   snapshots and cache keys `(paper_id, template_id, template_version)` remain untouched.
pub fn save_template(conn: &mut Connection, input: SaveTemplateInput) -> AppResult<TemplateDto> {
    let name = input.name.trim().to_string();
    if name.is_empty() {
        return Err(AppError::Validation("模板名称不能为空".into()));
    }
    let fields = sanitize_fields(input.fields)?;
    let fields_json = serde_json::to_string(&fields)?;
    let output_language = match input.output_language.trim() {
        "zh-CN" | "en-US" => input.output_language.trim().to_string(),
        _ => "zh-CN".to_string(),
    };
    let custom_instructions = input
        .custom_instructions
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let description = input.description.trim().to_string();
    let now = now_ms();

    let tx = conn.transaction()?;

    let target_id = if let Some(existing_id) = input.id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let existing = get_template(&tx, existing_id)?;
        if existing.is_builtin {
            return Err(AppError::Validation(
                "内置模板受保护不可直接修改，请先「复制为自定义模板」再编辑".into(),
            ));
        }

        if is_template_referenced(&tx, existing_id)? {
            // Freeze old version snapshot and insert incremented version row
            let max_version: i64 = tx.query_row(
                "SELECT COALESCE(MAX(version), 1) FROM templates WHERE slug = ?1",
                params![existing.slug],
                |r| r.get(0),
            )?;
            let new_version = max_version + 1;
            let next_id = new_id();
            tx.execute(
                r#"
                INSERT INTO templates (
                    id, slug, name, version, is_builtin, description,
                    output_language, fields_json, custom_instructions,
                    created_at, updated_at, deleted_at
                )
                VALUES (?1, ?2, ?3, ?4, 0, ?5, ?6, ?7, ?8, ?9, ?9, NULL)
                "#,
                params![
                    next_id,
                    existing.slug,
                    name,
                    new_version,
                    description,
                    output_language,
                    fields_json,
                    custom_instructions,
                    now,
                ],
            )?;
            next_id
        } else {
            tx.execute(
                r#"
                UPDATE templates
                SET name = ?2,
                    description = ?3,
                    output_language = ?4,
                    fields_json = ?5,
                    custom_instructions = ?6,
                    updated_at = ?7
                WHERE id = ?1
                "#,
                params![
                    existing_id,
                    name,
                    description,
                    output_language,
                    fields_json,
                    custom_instructions,
                    now,
                ],
            )?;
            existing_id.to_string()
        }
    } else {
        let slug = unique_custom_slug(
            &tx,
            input
                .slug
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(&name),
        )?;
        let id = new_id();
        tx.execute(
            r#"
            INSERT INTO templates (
                id, slug, name, version, is_builtin, description,
                output_language, fields_json, custom_instructions,
                created_at, updated_at, deleted_at
            )
            VALUES (?1, ?2, ?3, 1, 0, ?4, ?5, ?6, ?7, ?8, ?8, NULL)
            "#,
            params![
                id,
                slug,
                name,
                description,
                output_language,
                fields_json,
                custom_instructions,
                now,
            ],
        )?;
        id
    };

    tx.commit()?;
    get_template(conn, &target_id)
}

pub fn duplicate_template(
    conn: &mut Connection,
    template_id: &str,
    new_name: Option<String>,
) -> AppResult<TemplateDto> {
    let src = get_template(conn, template_id)?;
    let target_name = new_name
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| format!("{}（自定义）", src.name));

    save_template(
        conn,
        SaveTemplateInput {
            id: None,
            slug: Some(format!("{}-custom", src.slug)),
            name: target_name,
            description: src.description,
            output_language: src.output_language,
            fields: src.fields,
            custom_instructions: src.custom_instructions,
        },
    )
}

pub fn delete_template(conn: &mut Connection, template_id: &str) -> AppResult<()> {
    let existing = get_template(conn, template_id)?;
    if existing.is_builtin {
        return Err(AppError::Validation("内置科研模板不允许删除".into()));
    }
    let now = now_ms();
    conn.execute(
        "UPDATE templates SET deleted_at = ?2, updated_at = ?2 WHERE slug = ?1 AND is_builtin = 0 AND deleted_at IS NULL",
        params![existing.slug, now],
    )?;
    Ok(())
}

pub fn build_system_prompt(
    name: &str,
    version: i64,
    output_language: &str,
    fields: &[TemplateField],
    custom_instructions: Option<&str>,
) -> (String, String) {
    build_system_prompt_with_options(
        name,
        version,
        output_language,
        fields,
        custom_instructions,
        false,
    )
}

pub fn build_system_prompt_with_options(
    name: &str,
    version: i64,
    output_language: &str,
    fields: &[TemplateField],
    custom_instructions: Option<&str>,
    include_translation: bool,
) -> (String, String) {
    let lang_label = if output_language == "en-US" {
        "English"
    } else {
        "简体中文"
    };

    let mut field_defs = String::new();
    let mut schema_obj = Map::new();

    if include_translation {
        field_defs.push_str(
            "- `title_zh` (标题中文翻译, text, 必填): 准确流畅、符合学术规范的中文标题翻译（仅输出译文，不要附加解释或前缀）\n",
        );
        field_defs.push_str(
            "- `abstract_zh` (摘要中文翻译, text, 必填): 忠实准确、保留原文逻辑层次与分段结构的中文学术摘要翻译；若原文未提供摘要，必须返回 `null`，严禁臆造\n",
        );
        schema_obj.insert(
            "title_zh".into(),
            Value::String("<准确流畅的中文学术标题翻译>".into()),
        );
        schema_obj.insert(
            "abstract_zh".into(),
            Value::String("<忠实准确的中文学术摘要翻译（若无摘要必须填 null）>".into()),
        );
    }

    for f in fields {
        let req = if f.required { "必填" } else { "可选" };
        field_defs.push_str(&format!(
            "- `{}` ({}, {}, {}): {}\n",
            f.key, f.label, f.data_type, req, f.description
        ));
        let placeholder = match f.data_type.as_str() {
            "number" => Value::String(format!("<数值：{}，未报告填 null>", f.label)),
            "boolean" => Value::String(format!("<true/false：{}，未报告填 null>", f.label)),
            "list" => Value::Array(vec![Value::String(format!("<{}要点>", f.label))]),
            _ => Value::String(format!("<{}（未提及请填 null）>", f.label)),
        };
        schema_obj.insert(f.key.clone(), placeholder);
    }

    let schema_example =
        serde_json::to_string_pretty(&Value::Object(schema_obj)).unwrap_or_else(|_| "{}".into());

    let intro = if include_translation {
        format!(
            "你是一位严谨的科研文献结构化信息提取与学术翻译助手。请严格依据用户提供的学术文献标题、题录与摘要，在同一个 JSON 对象中一次完成「标题/摘要中文翻译」及「{name} (v{version})」模板的全部结构化字段提取。"
        )
    } else {
        format!(
            "你是一位严谨的科研文献结构化信息提取助手。请严格依据用户提供的学术文献标题、题录与摘要，按照「{name} (v{version})」模板提取信息并输出严格合法的 JSON 对象。"
        )
    };

    let mut prompt = format!(
        "{intro}\n\n\
         # 字段定义\n{field_defs}\n\
         # 强制输出规则\n\
         1. 输出语言：全部自然语言字段必须使用 **{lang_label}** 表述（保留原始英文术语缩写、统计符号与数值）。\n\
         2. 严禁臆造：只能基于提供的文献信息作答；若原文未提及或无法判断，必须将对应字段值设为 `null`，严禁猜测或编造。\n\
         3. 纯净 JSON：仅输出单个合法 JSON 对象，绝对不要附加任何解释性文字、前缀或 Markdown 代码块（如 ```json）。\n"
    );

    if include_translation {
        prompt.push_str(
            "4. 同步翻译要求：`title_zh` 与 `abstract_zh` 必须始终使用简体中文学术表达，且与模板提取字段合并在同一个 JSON 对象中一次返回；若原文无摘要，仍需翻译标题并将 `abstract_zh` 严格设为 `null`。\n",
        );
    }

    if let Some(instr) = custom_instructions.map(str::trim).filter(|s| !s.is_empty()) {
        let rule_no = if include_translation { 5 } else { 4 };
        prompt.push_str(&format!("{rule_no}. 模板补充指令：{instr}\n"));
    }

    prompt.push_str(&format!("\n# 目标 JSON 结构示例\n{schema_example}\n"));
    (prompt, schema_example)
}

pub fn preview_template_prompt(
    input: SaveTemplateInput,
    sample_abstract: Option<String>,
    include_translation: bool,
) -> AppResult<TemplatePromptPreview> {
    let fields = sanitize_fields(input.fields)?;
    let name = if input.name.trim().is_empty() {
        "未命名模板"
    } else {
        input.name.trim()
    };
    let (system_prompt, schema_example_json) = build_system_prompt_with_options(
        name,
        1,
        &input.output_language,
        &fields,
        input.custom_instructions.as_deref(),
        include_translation,
    );

    let sample = sample_abstract
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            "Title: Multi-center randomized trial of gut microbiota modulation combined with PD-1 blockade in NSCLC\nJournal: Nature Medicine (2025)\nAbstract: Background: Resistance to immune checkpoint blockade limits durable responses. Methods: In a randomized controlled trial of 240 patients, intervention (n=120) received fecal microbiota transplantation plus anti-PD-1 vs anti-PD-1 alone (n=120). Results: Median PFS improved from 5.4 to 9.8 months (HR 0.58, 95% CI 0.43-0.79, p=0.0004). Limitations: Single-region cohort.".into()
        });

    Ok(TemplatePromptPreview {
        system_prompt,
        user_prompt_sample: sample,
        schema_example_json,
    })
}

pub fn export_template_json(conn: &Connection, template_id: &str) -> AppResult<String> {
    let tpl = get_template(conn, template_id)?;
    let payload = ExportedTemplatePayload {
        schema_version: EXPORT_SCHEMA_VERSION,
        slug: Some(tpl.slug),
        name: tpl.name,
        description: tpl.description,
        output_language: tpl.output_language,
        fields: tpl.fields,
        custom_instructions: tpl.custom_instructions,
    };
    Ok(serde_json::to_string_pretty(&payload)?)
}

pub fn import_template_json(conn: &mut Connection, json_text: &str) -> AppResult<TemplateDto> {
    let parsed: ExportedTemplatePayload = serde_json::from_str(json_text).map_err(|err| {
        AppError::Validation(format!("模板 JSON 格式无效，无法解析：{err}"))
    })?;
    if parsed.schema_version != EXPORT_SCHEMA_VERSION {
        return Err(AppError::Validation(format!(
            "不支持的模板导入格式版本：{}",
            parsed.schema_version
        )));
    }
    save_template(
        conn,
        SaveTemplateInput {
            id: None,
            slug: parsed.slug,
            name: parsed.name,
            description: parsed.description,
            output_language: parsed.output_language,
            fields: parsed.fields,
            custom_instructions: parsed.custom_instructions,
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{migrations, seeds};

    fn setup_conn() -> Connection {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        migrations::run_migrations(&mut conn).unwrap();
        seeds::seed_builtin_templates(&mut conn).unwrap();
        conn
    }

    #[test]
    fn protects_builtin_templates_and_freezes_version_when_referenced() {
        let mut conn = setup_conn();
        let all = list_templates(&conn, false).unwrap();
        let builtin = all.iter().find(|t| t.is_builtin).unwrap();

        // Builtin cannot be overwritten or deleted
        assert!(delete_template(&mut conn, &builtin.id).is_err());
        assert!(save_template(
            &mut conn,
            SaveTemplateInput {
                id: Some(builtin.id.clone()),
                slug: None,
                name: "Hijacked".into(),
                description: "".into(),
                output_language: "zh-CN".into(),
                fields: builtin.fields.clone(),
                custom_instructions: None,
            }
        )
        .is_err());

        // Duplicate builtin -> custom v1
        let v1 = duplicate_template(&mut conn, &builtin.id, Some("课题组精读模板".into())).unwrap();
        assert!(!v1.is_builtin);
        assert_eq!(v1.version, 1);

        // Unreferenced edit updates in place (stays v1)
        let v1_edited = save_template(
            &mut conn,
            SaveTemplateInput {
                id: Some(v1.id.clone()),
                slug: None,
                name: "课题组精读模板 A".into(),
                description: "更新描述".into(),
                output_language: "zh-CN".into(),
                fields: v1.fields.clone(),
                custom_instructions: None,
            },
        )
        .unwrap();
        assert_eq!(v1_edited.id, v1.id);
        assert_eq!(v1_edited.version, 1);

        // Reference v1 in a project -> next edit MUST freeze v1 and create v2!
        let now = now_ms();
        conn.execute(
            "INSERT INTO projects (id, name, source_mode, template_id, template_version, created_at, updated_at)
             VALUES (?1, 'Ref Project', 'local_import', ?2, 1, ?3, ?3)",
            params![new_id(), v1.id, now],
        )
        .unwrap();

        let v2 = save_template(
            &mut conn,
            SaveTemplateInput {
                id: Some(v1.id.clone()),
                slug: None,
                name: "课题组精读模板 v2".into(),
                description: "新增字段".into(),
                output_language: "zh-CN".into(),
                fields: v1.fields.clone(),
                custom_instructions: Some("保留置信区间".into()),
            },
        )
        .unwrap();
        assert_ne!(v2.id, v1.id);
        assert_eq!(v2.slug, v1.slug);
        assert_eq!(v2.version, 2);

        // Latest list returns v2 for that slug, while old v1 snapshot still exists!
        assert!(get_template(&conn, &v1.id).is_ok());
        let latest = list_templates(&conn, false).unwrap();
        let found = latest.iter().find(|t| t.slug == v1.slug).unwrap();
        assert_eq!(found.version, 2);
    }

    #[test]
    fn export_and_import_template_json_roundtrip() {
        let mut conn = setup_conn();
        let all = list_templates(&conn, false).unwrap();
        let pico = all.iter().find(|t| t.slug == "clinical-pico").unwrap();

        let exported = export_template_json(&conn, &pico.id).unwrap();
        let imported = import_template_json(&mut conn, &exported).unwrap();

        assert!(!imported.is_builtin);
        assert_ne!(imported.id, pico.id);
        assert_eq!(imported.name, pico.name);
        assert_eq!(imported.fields, pico.fields);
    }

    #[test]
    fn rejects_reserved_translation_keys_case_insensitively() {
        let mut conn = setup_conn();
        for bad_key in ["title_zh", "TITLE_ZH", "abstract_zh", "Abstract_Zh"] {
            let err = save_template(
                &mut conn,
                SaveTemplateInput {
                    id: None,
                    slug: None,
                    name: "非法保留键模板".into(),
                    description: "".into(),
                    output_language: "zh-CN".into(),
                    fields: vec![TemplateField {
                        key: bad_key.into(),
                        label: "测试".into(),
                        description: "".into(),
                        data_type: "text".into(),
                        required: true,
                    }],
                    custom_instructions: None,
                },
            )
            .unwrap_err();
            assert!(
                err.to_string().contains("保留键"),
                "expected reserved-key rejection for {bad_key}, got {err}"
            );
        }
    }
}
