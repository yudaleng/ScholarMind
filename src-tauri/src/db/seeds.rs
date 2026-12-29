use rusqlite::{params, Connection};

use crate::db::{new_id, now_ms};
use crate::error::AppResult;
use crate::models::TemplateField;

struct BuiltinTemplateSeed {
    slug: &'static str,
    name: &'static str,
    version: i64,
    description: &'static str,
    output_language: &'static str,
    custom_instructions: &'static str,
    fields: Vec<TemplateField>,
}

fn builtin_templates() -> Vec<BuiltinTemplateSeed> {
    vec![
        BuiltinTemplateSeed {
            slug: "general-abstract-reading",
            name: "通用科研摘要精读",
            version: 1,
            description: "适用于理工、生医及社科多学科文献的常规精读，提炼背景、方法、关键结果、结论与研究局限。",
            output_language: "zh-CN",
            custom_instructions: "严格忠实于所给标题与摘要，保留关键样本量、统计指标与效应量；若摘要未提及某项内容，请填写 null，切勿臆造。",
            fields: vec![
                TemplateField {
                    key: "background_problem".into(),
                    label: "研究背景与问题".into(),
                    description: "简述该研究切入的科学背景、现有空白及明确要解决的核心问题。".into(),
                    data_type: "text".into(),
                    required: true,
                },
                TemplateField {
                    key: "core_methods".into(),
                    label: "核心方法".into(),
                    description: "概括实验设计、模型算法、数据集、队列构建或核心技术路线。".into(),
                    data_type: "text".into(),
                    required: true,
                },
                TemplateField {
                    key: "key_results".into(),
                    label: "主要结果与数据".into(),
                    description: "提取关键定量指标、对比提升幅度、统计显著性（如 p 值、HR/OR、CI）及核心发现。".into(),
                    data_type: "text".into(),
                    required: true,
                },
                TemplateField {
                    key: "core_conclusion".into(),
                    label: "核心结论".into(),
                    description: "总结作者得出的最终科学结论及其理论或应用意义。".into(),
                    data_type: "text".into(),
                    required: true,
                },
                TemplateField {
                    key: "limitations".into(),
                    label: "研究局限".into(),
                    description: "提取摘要中明确提及的局限性、边界条件或后续工作方向；未提及则填 null。".into(),
                    data_type: "text".into(),
                    required: false,
                },
                TemplateField {
                    key: "takeaways_notes".into(),
                    label: "启发与备注".into(),
                    description: "提炼可复用的方法亮点、潜在争议点或值得进一步追踪的关键词。".into(),
                    data_type: "text".into(),
                    required: false,
                },
            ],
        },
        BuiltinTemplateSeed {
            slug: "clinical-pico",
            name: "临床与医学文献提取（PICO）",
            version: 1,
            description: "遵循循证医学 PICO 框架，系统提取临床研究设计、人群样本量、干预/暴露、对照与主要结局指标。",
            output_language: "zh-CN",
            custom_instructions: "优先使用规范临床医学术语，尽量保留样本量 n、随访时长、主要终点指标及统计置信区间；摘要未报告项请填 null。",
            fields: vec![
                TemplateField {
                    key: "study_design".into(),
                    label: "研究设计类型".into(),
                    description: "如随机对照试验（RCT）、前瞻性队列、回顾性病例对照、横断面研究、Meta 分析等。".into(),
                    data_type: "text".into(),
                    required: true,
                },
                TemplateField {
                    key: "population_sample".into(),
                    label: "研究对象与样本量".into(),
                    description: "纳入人群特征（疾病类型、年龄/分期、多中心情况）及总样本量/各组例数（P）。".into(),
                    data_type: "text".into(),
                    required: true,
                },
                TemplateField {
                    key: "intervention_exposure".into(),
                    label: "干预或暴露措施".into(),
                    description: "治疗方案、药物剂量疗程、手术方式或核心暴露因素（I/E）。".into(),
                    data_type: "text".into(),
                    required: true,
                },
                TemplateField {
                    key: "comparator".into(),
                    label: "对照组".into(),
                    description: "安慰剂、标准治疗、空白对照或其他对比方案（C）；单臂研究请注明单臂。".into(),
                    data_type: "text".into(),
                    required: true,
                },
                TemplateField {
                    key: "primary_outcomes".into(),
                    label: "主要结局指标".into(),
                    description: "主要终点指标及具体效应值（如 OS、PFS、有效率、HR/RR/OR、95% CI、p 值）（O）。".into(),
                    data_type: "text".into(),
                    required: true,
                },
                TemplateField {
                    key: "clinical_conclusion".into(),
                    label: "核心结论".into(),
                    description: "临床获益、安全性及对诊疗实践的最终结论。".into(),
                    data_type: "text".into(),
                    required: true,
                },
            ],
        },
        BuiltinTemplateSeed {
            slug: "review-screening",
            name: "综述文献快速初筛",
            version: 1,
            description: "面向系统综述与课题调研的大批量初筛场景，快速提炼主题、创新点并给出纳入建议与判断理由。",
            output_language: "zh-CN",
            custom_instructions: "初步纳入建议字段仅允许输出以下枚举值之一：纳入、排除、待定；判断理由须给出可核验的具体依据。",
            fields: vec![
                TemplateField {
                    key: "topic_overview".into(),
                    label: "核心主题概述".into(),
                    description: "用 1-2 句话概括该文献的核心研究对象、场景与主线。".into(),
                    data_type: "text".into(),
                    required: true,
                },
                TemplateField {
                    key: "main_innovations".into(),
                    label: "主要创新点".into(),
                    description: "列出文献在方法、视角、数据或发现上的主要贡献与差异化亮点。".into(),
                    data_type: "text".into(),
                    required: true,
                },
                TemplateField {
                    key: "screening_recommendation".into(),
                    label: "初步纳入建议".into(),
                    description: "基于摘要相关性与证据完整度给出初筛建议（枚举：纳入 / 排除 / 待定）。".into(),
                    data_type: "enum".into(),
                    required: true,
                },
                TemplateField {
                    key: "rationale".into(),
                    label: "判断理由".into(),
                    description: "简明说明给出上述纳入/排除/待定建议的关键依据，便于人工复核。".into(),
                    data_type: "text".into(),
                    required: true,
                },
            ],
        },
    ]
}

pub fn seed_builtin_templates(conn: &mut Connection) -> AppResult<()> {
    let now = now_ms();
    let tx = conn.transaction()?;

    for seed in builtin_templates() {
        let fields_json = serde_json::to_string(&seed.fields)?;
        let id = new_id();
        tx.execute(
            r#"
            INSERT INTO templates (
                id, slug, name, version, is_builtin, description,
                output_language, fields_json, custom_instructions,
                created_at, updated_at, deleted_at
            )
            VALUES (?1, ?2, ?3, ?4, 1, ?5, ?6, ?7, ?8, ?9, ?9, NULL)
            ON CONFLICT(slug, version) DO NOTHING
            "#,
            params![
                id,
                seed.slug,
                seed.name,
                seed.version,
                seed.description,
                seed.output_language,
                fields_json,
                seed.custom_instructions,
                now,
            ],
        )?;
    }

    tx.commit()?;
    Ok(())
}
