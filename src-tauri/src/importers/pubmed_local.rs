use std::collections::HashMap;
use std::sync::OnceLock;

use regex::Regex;
use serde_json::{Map, Value};

use crate::dedup::{extract_year, normalize_doi, normalize_pmid};
use crate::models::PaperCandidate;

const READABLE_ABSTRACT_STOP_SECTIONS: &[&str] = &[
    "author information",
    "authors",
    "collaborators",
    "conflict of interest statement",
    "conflict of interest",
    "copyright",
    "doi",
    "keywords",
    "mesh terms",
    "pmid",
    "publication types",
    "related information",
    "substances",
];

fn medline_field_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^([A-Z0-9]{2,4})\s*-\s*(.*)$").unwrap())
}

fn aid_doi_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)^(.+?)\s+\[(doi|pii)\]$").unwrap())
}

fn readable_record_start_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^\s*\d+\.\s+(.+)$").unwrap())
}

fn readable_section_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^[A-Za-z][A-Za-z\s/\-]{0,60}:?$").unwrap())
}

pub fn looks_like_medline(text: &str) -> bool {
    let re = medline_field_re();
    let mut hits = 0usize;
    for line in text.lines().take(60) {
        if re.is_match(line) {
            hits += 1;
            if hits >= 2 {
                return true;
            }
        }
    }
    false
}

pub fn parse_pubmed_text(text: &str) -> (Vec<PaperCandidate>, Vec<String>) {
    if looks_like_medline(text) {
        parse_medline(text)
    } else {
        parse_readable(text)
    }
}

fn parse_medline(text: &str) -> (Vec<PaperCandidate>, Vec<String>) {
    let re = medline_field_re();
    let aid_re = aid_doi_re();

    let mut records: Vec<PaperCandidate> = Vec::new();
    let mut current: HashMap<String, Vec<String>> = HashMap::new();
    let mut current_raw: Vec<String> = Vec::new();
    let mut current_tag: Option<String> = None;

    let flush = |fields: &mut HashMap<String, Vec<String>>,
                 raw_lines: &mut Vec<String>,
                 out: &mut Vec<PaperCandidate>| {
        if fields.is_empty() {
            raw_lines.clear();
            return;
        }
        if let Some(cand) = medline_map_to_candidate(fields, &raw_lines.join("\n")) {
            out.push(cand);
        }
        fields.clear();
        raw_lines.clear();
    };

    for line in text.lines() {
        if line.trim().is_empty() {
            flush(&mut current, &mut current_raw, &mut records);
            current_tag = None;
            continue;
        }
        current_raw.push(line.to_string());

        if let Some(caps) = re.captures(line) {
            let mut tag = caps[1].to_string();
            let mut value = caps[2].trim().to_string();

            // Starting a new PMID inside a block without blank line separation
            if tag == "PMID" && current.contains_key("PMID") {
                let last = current_raw.pop();
                flush(&mut current, &mut current_raw, &mut records);
                if let Some(l) = last {
                    current_raw.push(l);
                }
            }

            if (tag == "AID" || tag == "LID") && aid_re.is_match(&value) {
                if let Some(aid_caps) = aid_re.captures(&value) {
                    if aid_caps[2].eq_ignore_ascii_case("doi") {
                        tag = "DOI".to_string();
                        value = aid_caps[1].trim().to_string();
                    }
                }
            }

            current.entry(tag.clone()).or_default().push(value);
            current_tag = Some(tag);
        } else if let Some(tag) = &current_tag {
            if let Some(list) = current.get_mut(tag) {
                if let Some(last) = list.last_mut() {
                    if !last.is_empty() {
                        last.push(' ');
                    }
                    last.push_str(line.trim());
                }
            }
        }
    }

    flush(&mut current, &mut current_raw, &mut records);
    (records, vec![])
}

fn medline_map_to_candidate(
    fields: &HashMap<String, Vec<String>>,
    raw_record: &str,
) -> Option<PaperCandidate> {
    let first = |k: &str| -> Option<String> {
        fields
            .get(k)
            .and_then(|v| v.first())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    };
    let joined = |k: &str| -> Option<String> {
        fields
            .get(k)
            .map(|v| v.join(" ").trim().to_string())
            .filter(|s| !s.is_empty())
    };

    let pmid = normalize_pmid(first("PMID").as_deref());
    let title = joined("TI").unwrap_or_default();
    let doi = normalize_doi(first("DOI").as_deref());
    if title.is_empty() && pmid.is_none() && doi.is_none() {
        return None;
    }

    // Prefer FAU (full author name) over AU
    let authors = fields
        .get("FAU")
        .filter(|v| !v.is_empty())
        .or_else(|| fields.get("AU"))
        .cloned()
        .unwrap_or_default();

    // Prefer JT (Journal Title full name) for journal_full, keep TA for journal_abbr
    let journal_full = first("JT");
    let journal_abbr = first("TA");

    let publication_year = first("DP")
        .and_then(|s| extract_year(&s))
        .or_else(|| first("DEP").and_then(|s| extract_year(&s)));

    let abstract_text = joined("AB").or_else(|| joined("OAB"));

    let mut keywords = Vec::new();
    for tag in ["OT", "MH"] {
        if let Some(list) = fields.get(tag) {
            for kw in list {
                let cleaned = kw.trim().trim_start_matches('*').to_string();
                if !cleaned.is_empty()
                    && !keywords.iter().any(|k: &String| k.eq_ignore_ascii_case(&cleaned))
                {
                    keywords.push(cleaned);
                }
            }
        }
    }

    let mut extra_fields = Map::new();
    for (k, v) in fields {
        if matches!(k.as_str(), "TI" | "AB" | "OAB" | "FAU" | "AU" | "JT" | "TA" | "DOI" | "PMID") {
            continue;
        }
        if v.len() == 1 {
            extra_fields.insert(k.clone(), Value::String(v[0].clone()));
        } else if !v.is_empty() {
            extra_fields.insert(
                k.clone(),
                Value::Array(v.iter().cloned().map(Value::String).collect()),
            );
        }
    }

    Some(PaperCandidate {
        pmid,
        doi,
        title,
        authors,
        journal_full,
        journal_abbr,
        publication_year,
        keywords,
        abstract_text,
        extra_fields,
        raw_record: Some(raw_record.to_string()),
        source_type: "pubmed".into(),
        source_file: None,
    })
}

fn parse_readable(text: &str) -> (Vec<PaperCandidate>, Vec<String>) {
    let start_re = readable_record_start_re();
    let mut blocks: Vec<Vec<String>> = Vec::new();
    let mut current: Vec<String> = Vec::new();

    for line in text.lines() {
        if start_re.is_match(line) && !current.is_empty() {
            blocks.push(current);
            current = Vec::new();
        }
        current.push(line.to_string());
    }
    if !current.is_empty() {
        blocks.push(current);
    }

    let mut records = Vec::new();
    for block in blocks {
        if let Some(cand) = parse_readable_block(&block) {
            records.push(cand);
        }
    }

    (records, vec![])
}

fn normalize_section_name(line: &str) -> String {
    let trimmed = line.trim();
    if !readable_section_re().is_match(trimmed) {
        return String::new();
    }
    trimmed
        .trim_end_matches(':')
        .trim()
        .to_ascii_lowercase()
}

/// Parses the citation header line (e.g. "1. Nat Med. 2024 Mar;30(3):712-720. doi: 10.1038/...")
/// to cleanly strip volume/issue/pages/DOI and extract journal name + 4-digit year.
fn parse_readable_citation_header(first_line: &str) -> (Option<String>, Option<i64>, Option<String>) {
    let stripped = readable_record_start_re()
        .captures(first_line)
        .map(|c| c[1].trim().to_string())
        .unwrap_or_else(|| first_line.trim().to_string());

    let year = extract_year(&stripped);
    let doi = stripped
        .to_ascii_lowercase()
        .find("doi:")
        .and_then(|pos| {
            let after = stripped[pos + 4..].trim();
            let token = after.split_whitespace().next().unwrap_or("");
            normalize_doi(Some(token))
        });

    // Journal is the segment before the first period followed by space+year (or before year token)
    let journal = if let Some(y) = year {
        let y_str = y.to_string();
        if let Some(pos) = stripped.find(&y_str) {
            let prefix = stripped[..pos].trim().trim_end_matches(['.', ',', ';']).trim();
            if prefix.is_empty() {
                None
            } else {
                Some(prefix.to_string())
            }
        } else {
            None
        }
    } else {
        stripped
            .split('.')
            .next()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    };

    (journal, year, doi)
}

fn parse_readable_block(raw_lines: &[String]) -> Option<PaperCandidate> {
    let lines: Vec<String> = raw_lines.iter().map(|l| l.trim().to_string()).collect();
    let first_non_empty = lines.iter().find(|l| !l.is_empty())?;

    let (journal, year, header_doi) = parse_readable_citation_header(first_non_empty);

    let abstract_idx = lines
        .iter()
        .position(|l| normalize_section_name(l) == "abstract");
    let title_search_end = abstract_idx.unwrap_or(lines.len());

    // P2-2: Join wrapped multi-line title paragraphs and allow short titles without arbitrary >15 char threshold
    let mut title_parts: Vec<String> = Vec::new();
    let mut title_end_idx: Option<usize> = None;
    for (i, line) in lines.iter().enumerate().take(title_search_end) {
        if i == 0 && readable_record_start_re().is_match(line) {
            continue;
        }
        if line.is_empty() {
            if !title_parts.is_empty() {
                break;
            }
            continue;
        }
        let sec = normalize_section_name(line);
        if sec == "author information" || sec == "authors" {
            if !title_parts.is_empty() {
                break;
            }
            continue;
        }
        if line.contains("PMID:") {
            if !title_parts.is_empty() {
                break;
            }
            continue;
        }
        title_parts.push(line.clone());
        title_end_idx = Some(i);
        // If the line ends with sentence-final punctuation and the next non-empty line looks like authors (contains commas & initials), stop joining
        if line.ends_with(['.', '?', '!']) {
            if let Some(next_line) = lines.get(i + 1) {
                if next_line.is_empty() || next_line.contains(',') {
                    break;
                }
            }
        }
    }
    let title = title_parts.join(" ");

    let mut authors = Vec::new();
    if let Some(t_idx) = title_end_idx {
        for next in lines.iter().skip(t_idx + 1).take(3) {
            if next.is_empty() {
                continue;
            }
            let sec = normalize_section_name(next);
            if sec == "author information" || sec == "abstract" {
                break;
            }
            authors = next
                .split(',')
                .map(|a| a.trim().trim_end_matches('.').to_string())
                .filter(|a| !a.is_empty())
                .collect();
            break;
        }
    }

    // Abstract extraction obeying all 13 stop sections
    let mut abstract_parts = Vec::new();
    if let Some(a_idx) = abstract_idx {
        let a_line = &lines[a_idx];
        if let Some(colon) = a_line.find(':') {
            let after = a_line[colon + 1..].trim();
            if !after.is_empty() {
                abstract_parts.push(after.to_string());
            }
        }
        for line in lines.iter().skip(a_idx + 1) {
            if line.is_empty() {
                continue;
            }
            let lower = line.to_ascii_lowercase();
            let sec = normalize_section_name(line);
            if READABLE_ABSTRACT_STOP_SECTIONS.contains(&sec.as_str())
                || sec.starts_with("pmid")
                || sec.starts_with("doi")
                || lower.starts_with("pmid:")
                || lower.starts_with("doi:")
            {
                break;
            }
            abstract_parts.push(line.clone());
        }
    }
    let abstract_text = if abstract_parts.is_empty() {
        None
    } else {
        Some(abstract_parts.join(" "))
    };

    let extract_labeled = |label: &str| -> Option<String> {
        let prefix = format!("{}:", label.to_ascii_lowercase());
        for line in &lines {
            let lower = line.to_ascii_lowercase();
            if let Some(pos) = lower.find(&prefix) {
                let rest = line[pos + prefix.len()..].trim();
                let token = rest.split_whitespace().next().unwrap_or("").trim();
                if !token.is_empty() {
                    return Some(token.to_string());
                }
            }
        }
        None
    };

    let pmid = normalize_pmid(extract_labeled("PMID").as_deref());
    let doi = normalize_doi(extract_labeled("DOI").as_deref()).or(header_doi);

    if title.is_empty() && abstract_text.is_none() && doi.is_none() && pmid.is_none() {
        return None;
    }

    let mut keywords = Vec::new();
    for line in &lines {
        let lower = line.to_ascii_lowercase();
        if let Some(rest) = lower.strip_prefix("keywords:") {
            let original = &line[line.len() - rest.len()..];
            keywords = original
                .split([';', ','])
                .map(|s| s.trim().trim_end_matches('.').to_string())
                .filter(|s| !s.is_empty())
                .collect();
            break;
        }
    }

    Some(PaperCandidate {
        pmid,
        doi,
        title,
        authors,
        journal_full: None,
        journal_abbr: journal,
        publication_year: year,
        keywords,
        abstract_text,
        extra_fields: Map::new(),
        raw_record: Some(raw_lines.join("\n")),
        source_type: "pubmed".into(),
        source_file: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_medline_nbib_preferring_jt_and_fau_with_oab_fallback() {
        let nbib = "\
PMID- 39112233
DP  - 2025 Feb
TI  - Spatial Transcriptomics of Tumor Microenvironments
      Across Pan-Cancer Cohorts.
OAB - Multi-line other abstract demonstrating
      fallback when AB is absent.
FAU - Wang, Jun
AU  - Wang J
FAU - Smith, Elena
AU  - Smith E
JT  - Nature Biotechnology
TA  - Nat Biotechnol
AID - 10.1038/s41587-025-0001-2 [doi]
OT  - Spatial transcriptomics
OT  - Cancer immunology
";
        let (records, _) = parse_pubmed_text(nbib);
        assert_eq!(records.len(), 1);
        let r = &records[0];
        assert_eq!(r.pmid.as_deref(), Some("39112233"));
        assert_eq!(r.publication_year, Some(2025));
        assert_eq!(
            r.title,
            "Spatial Transcriptomics of Tumor Microenvironments Across Pan-Cancer Cohorts."
        );
        assert_eq!(r.authors, vec!["Wang, Jun", "Smith, Elena"]);
        assert_eq!(r.journal_full.as_deref(), Some("Nature Biotechnology"));
        assert_eq!(r.journal_abbr.as_deref(), Some("Nat Biotechnol"));
        assert_eq!(r.doi.as_deref(), Some("10.1038/s41587-025-0001-2"));
        assert!(r.abstract_text.as_deref().unwrap().contains("fallback when AB is absent"));
        assert_eq!(r.keywords, vec!["Spatial transcriptomics", "Cancer immunology"]);
    }

    #[test]
    fn parses_pubmed_readable_text_extracting_clean_journal_and_year() {
        let readable = "\
1. Nat Med. 2024 Mar;30(3):712-720. doi: 10.1038/s41591-024-02812-x.

Foundation Models Improve Clinical Trial Matching Across Oncology Centers

Zhang A(1), Li B(2).

Author information:
(1) Department of Medicine.

Abstract:
Background: Trial matching is labor intensive.
Conclusions: Our model achieved 94% precision.

Keywords: Clinical trials; LLM.
Conflict of interest statement:
The authors declare no conflicts.

DOI: 10.1038/s41591-024-02812-x
PMID: 38450001
";
        let (records, _) = parse_pubmed_text(readable);
        assert_eq!(records.len(), 1);
        let r = &records[0];
        assert_eq!(r.journal_abbr.as_deref(), Some("Nat Med"));
        assert_eq!(r.publication_year, Some(2024));
        assert_eq!(
            r.title,
            "Foundation Models Improve Clinical Trial Matching Across Oncology Centers"
        );
        assert_eq!(r.pmid.as_deref(), Some("38450001"));
        assert_eq!(r.doi.as_deref(), Some("10.1038/s41591-024-02812-x"));
        assert!(r.abstract_text.as_deref().unwrap().contains("94% precision"));
        assert!(!r.abstract_text.as_deref().unwrap().contains("no conflicts"));
        assert_eq!(r.keywords, vec!["Clinical trials", "LLM"]);
    }
}
