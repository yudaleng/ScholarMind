use serde_json::{Map, Value};

use crate::llm::thinking::strip_think_tags;
use crate::models::ModelPricing;

pub struct PaperInputFields<'a> {
    pub title: &'a str,
    pub authors: &'a [String],
    pub journal: Option<&'a str>,
    pub publication_year: Option<i64>,
    pub keywords: &'a [String],
    pub doi: Option<&'a str>,
    pub abstract_text: Option<&'a str>,
}

/// Builds the LLM user prompt content for a paper.
/// - When abstract is present: includes title/journal/year + full abstract.
/// - When abstract is missing: falls back to full bibliographic metadata with
///   a strict no-hallucination `null` instruction (never drops the paper unless
///   both abstract and metadata are completely empty).
pub fn build_paper_analysis_input(paper: &PaperInputFields<'_>) -> Option<(String, bool)> {
    build_paper_analysis_input_with_translation(paper, false)
}

pub fn build_paper_analysis_input_with_translation(
    paper: &PaperInputFields<'_>,
    include_translation: bool,
) -> Option<(String, bool)> {
    let abs = paper
        .abstract_text
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let mut meta_lines = Vec::new();
    let title = paper.title.trim();
    if !title.is_empty() && title != "Untitled Record" {
        meta_lines.push(format!("标题：{title}"));
    }
    if !paper.authors.is_empty() {
        meta_lines.push(format!("作者：{}", paper.authors.join(", ")));
    }
    if let Some(j) = paper.journal.map(str::trim).filter(|s| !s.is_empty()) {
        meta_lines.push(format!("期刊：{j}"));
    }
    if let Some(y) = paper.publication_year {
        meta_lines.push(format!("发表年份：{y}"));
    }
    if !paper.keywords.is_empty() {
        meta_lines.push(format!("关键词：{}", paper.keywords.join("; ")));
    }
    if let Some(d) = paper.doi.map(str::trim).filter(|s| !s.is_empty()) {
        meta_lines.push(format!("DOI：{d}"));
    }

    if let Some(abstract_body) = abs {
        let mut out = String::new();
        if !meta_lines.is_empty() {
            out.push_str(&meta_lines.join("\n"));
            out.push_str("\n\n");
        }
        out.push_str("摘要：\n");
        out.push_str(abstract_body);
        Some((out, false))
    } else if !meta_lines.is_empty() {
        let translation_note = if include_translation {
            "仍请将标题准确翻译为中文填入 `title_zh`，因原文无摘要，`abstract_zh` 必须返回 null，严禁臆造。"
        } else {
            ""
        };
        let fallback = format!(
            "注意：原始记录未提供摘要。以下仅为有限的文献题录信息，请仅基于这些明确信息提取对应字段；无法判断的字段必须返回 null，严禁猜测或臆造。{translation_note}\n\n{}",
            meta_lines.join("\n")
        );
        Some((fallback, true))
    } else {
        None
    }
}

fn clean_translation_value(val: Option<Value>) -> Option<String> {
    match val {
        Some(Value::String(s)) => {
            let trimmed = s.trim();
            if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("null") {
                None
            } else {
                Some(trimmed.to_string())
            }
        }
        _ => None,
    }
}

/// Extracts and removes reserved translation keys (`title_zh`, `abstract_zh`) from the
/// parsed LLM JSON object so custom template `structured_json` remains completely clean.
/// When `has_abstract == false`, `abstract_zh` is forced to `None` to prevent hallucinated summaries.
pub fn extract_translation_fields(
    structured: &mut Map<String, Value>,
    has_abstract: bool,
) -> (Option<String>, Option<String>) {
    let title_zh = clean_translation_value(structured.remove("title_zh"));
    let raw_abstract_zh = clean_translation_value(structured.remove("abstract_zh"));
    let abstract_zh = if has_abstract { raw_abstract_zh } else { None };
    (title_zh, abstract_zh)
}

#[derive(Debug, Clone)]
pub struct ParsedLlmJson {
    pub structured: Option<Map<String, Value>>,
    pub tier: u8,
    pub parse_warning: Option<String>,
}

/// Three-tier tolerant JSON parser:
/// 1) Direct parse as JSON object.
/// 2) Strip Markdown code fences and extract substring from first `{` to last `}`.
/// 3) Preserve raw response with a parse warning so paid model output is never lost.
pub fn parse_three_tier_json(raw: &str) -> ParsedLlmJson {
    let cleaned = strip_think_tags(raw);
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        return ParsedLlmJson {
            structured: None,
            tier: 3,
            parse_warning: Some("模型返回内容为空".into()),
        };
    }

    // Tier 1: Direct JSON object parse
    if let Ok(Value::Object(map)) = serde_json::from_str::<Value>(trimmed) {
        return ParsedLlmJson {
            structured: Some(map),
            tier: 1,
            parse_warning: None,
        };
    }

    // Tier 2: Strip fences and extract first `{` .. last `}`
    let unfenced = strip_code_fences(trimmed);
    if let Ok(Value::Object(map)) = serde_json::from_str::<Value>(unfenced) {
        return ParsedLlmJson {
            structured: Some(map),
            tier: 2,
            parse_warning: None,
        };
    }

    if let (Some(start), Some(end)) = (unfenced.find('{'), unfenced.rfind('}')) {
        if start < end {
            let slice = &unfenced[start..=end];
            if let Ok(Value::Object(map)) = serde_json::from_str::<Value>(slice) {
                return ParsedLlmJson {
                    structured: Some(map),
                    tier: 2,
                    parse_warning: None,
                };
            }
        }
    }

    // Tier 3: Fallback — preserve raw_response with explicit parse warning
    ParsedLlmJson {
        structured: None,
        tier: 3,
        parse_warning: Some("AI 返回结果未能解析为标准 JSON，已完整保留原始响应文本".into()),
    }
}

fn strip_code_fences(input: &str) -> &str {
    let trimmed = input.trim();
    if let Some(rest) = trimmed.strip_prefix("```") {
        let body = rest
            .split_once('\n')
            .map(|(_, after)| after)
            .unwrap_or(rest);
        return body.trim_end_matches("```").trim();
    }
    trimmed
}

pub fn parse_retry_after_secs(header_val: &str) -> Option<u64> {
    let trimmed = header_val.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(secs) = trimmed.parse::<u64>() {
        return Some(secs.min(120));
    }
    if let Ok(dt) = chrono::DateTime::parse_from_rfc2822(trimmed) {
        let diff = dt.signed_duration_since(chrono::Utc::now()).num_seconds();
        if diff > 0 {
            return Some((diff as u64).min(120));
        }
        return Some(1);
    }
    None
}

pub fn estimate_tokens(text: &str) -> u64 {
    if text.trim().is_empty() {
        return 0;
    }
    // Conservative mixed CJK/English token approximation
    let mut approx = 0.0f64;
    for ch in text.chars() {
        if ch.is_ascii() {
            approx += 0.28;
        } else {
            approx += 0.85;
        }
    }
    approx.ceil().max(1.0) as u64
}

pub fn estimate_cost(
    pricing: Option<&ModelPricing>,
    prompt_tokens: u64,
    completion_tokens: u64,
) -> Option<f64> {
    let p = pricing?;
    if p.is_free {
        return Some(0.0);
    }
    let cost = (prompt_tokens as f64 / 1_000_000.0) * p.input_per_million
        + (completion_tokens as f64 / 1_000_000.0) * p.output_per_million;
    Some(cost)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn three_tier_json_parser_handles_direct_fenced_and_raw_fallback() {
        let t1 = parse_three_tier_json(r#"{"core_conclusion": "Effective"}"#);
        assert_eq!(t1.tier, 1);
        assert_eq!(
            t1.structured.unwrap().get("core_conclusion").and_then(Value::as_str),
            Some("Effective")
        );

        let t2 = parse_three_tier_json(
            "Here is the extraction:\n```json\n{\"core_conclusion\": \"Positive\"}\n```\nDone.",
        );
        assert_eq!(t2.tier, 2);
        assert_eq!(
            t2.structured.unwrap().get("core_conclusion").and_then(Value::as_str),
            Some("Positive")
        );

        let t3 = parse_three_tier_json("This model returned plain prose without braces.");
        assert_eq!(t3.tier, 3);
        assert!(t3.structured.is_none());
        assert!(t3.parse_warning.is_some());
    }

    #[test]
    fn builds_no_abstract_bibliographic_fallback() {
        let authors = vec!["Lin, M".to_string()];
        let keywords = vec!["Oncology".to_string()];
        let input = build_paper_analysis_input(&PaperInputFields {
            title: "Precision Immunotherapy Trial",
            authors: &authors,
            journal: Some("Nature Medicine"),
            publication_year: Some(2025),
            keywords: &keywords,
            doi: Some("10.1038/test"),
            abstract_text: None,
        })
        .unwrap();
        assert!(input.1, "must mark fallback=true");
        assert!(input.0.contains("未提供摘要"));
        assert!(input.0.contains("null"));
        assert!(input.0.contains("Precision Immunotherapy Trial"));

        let empty = build_paper_analysis_input(&PaperInputFields {
            title: "",
            authors: &[],
            journal: None,
            publication_year: None,
            keywords: &[],
            doi: None,
            abstract_text: None,
        });
        assert!(empty.is_none());
    }

    #[test]
    fn parses_retry_after_seconds() {
        assert_eq!(parse_retry_after_secs("5"), Some(5));
        assert_eq!(parse_retry_after_secs("999"), Some(120));
        assert_eq!(parse_retry_after_secs("invalid"), None);
    }
}
