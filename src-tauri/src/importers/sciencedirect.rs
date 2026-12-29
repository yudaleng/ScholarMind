use std::sync::OnceLock;

use regex::Regex;
use serde_json::{Map, Value};

use crate::dedup::{extract_year, normalize_doi};
use crate::models::PaperCandidate;

fn doi_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)(?:https?://(?:dx\.)?doi\.org/|doi:\s*)(10\.\d{4,9}/[^\s,;]+)").unwrap()
    })
}

fn journal_volume_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)^([^,]+?)(?:,\s*(?:volume|vol\.?)\b.*)?$").unwrap())
}

fn is_metadata_line(line: &str) -> bool {
    let lower = line.trim().to_ascii_lowercase();
    lower.starts_with("abstract")
        || lower.starts_with("keywords")
        || lower.starts_with("https://doi.org/")
        || lower.starts_with("http://doi.org/")
        || lower.starts_with("doi:")
        || lower.starts_with("http://www.sciencedirect.com")
        || lower.starts_with("https://www.sciencedirect.com")
        || lower.starts_with("issn ")
        || lower.contains("volume ")
        || lower.contains("©")
}

/// Parses ScienceDirect plain-text exports.
/// Fixes legacy bugs:
/// 1) Handles Windows CRLF (normalized before reaching here) cleanly.
/// 2) Never silently drops articles missing `Keywords` or `Volume`.
pub fn parse_sciencedirect_text(text: &str) -> (Vec<PaperCandidate>, Vec<String>) {
    let mut records = Vec::new();
    let mut blocks: Vec<Vec<String>> = Vec::new();
    let mut current: Vec<String> = Vec::new();

    for line in text.lines() {
        if line.trim().is_empty() {
            if !current.is_empty() {
                blocks.push(current);
                current = Vec::new();
            }
        } else {
            current.push(line.trim().to_string());
        }
    }
    if !current.is_empty() {
        blocks.push(current);
    }

    for block in blocks {
        if let Some(cand) = parse_entry(&block) {
            records.push(cand);
        }
    }

    (records, vec![])
}

fn parse_entry(lines: &[String]) -> Option<PaperCandidate> {
    if lines.len() < 2 {
        return None;
    }

    let authors_raw = lines[0].trim().trim_end_matches(',');
    let authors: Vec<String> = authors_raw
        .split([',', ';'])
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect();

    let mut title = String::new();
    let mut journal_full: Option<String> = None;
    let mut publication_year: Option<i64> = None;
    let mut doi: Option<String> = None;
    let mut abstract_text: Option<String> = None;
    let mut keywords: Vec<String> = Vec::new();
    let mut extra_fields = Map::new();

    let mut i = 1usize;
    while i < lines.len() {
        let line = &lines[i];
        let lower = line.to_ascii_lowercase();

        if title.is_empty() && !is_metadata_line(line) {
            title = line.trim().trim_end_matches(',').trim().to_string();
            i += 1;
            continue;
        }

        if let Some(caps) = doi_re().captures(line) {
            doi = normalize_doi(Some(&caps[1]));
            i += 1;
            continue;
        }

        if lower.starts_with("http://www.sciencedirect.com")
            || lower.starts_with("https://www.sciencedirect.com")
        {
            extra_fields.insert("url".into(), Value::String(line.clone()));
            i += 1;
            continue;
        }

        if lower.starts_with("issn") {
            let issn = line[4..].trim().trim_start_matches(':').trim();
            if !issn.is_empty() {
                extra_fields.insert("issn".into(), Value::String(issn.to_string()));
            }
            i += 1;
            continue;
        }

        if lower.starts_with("abstract") {
            let first_part = line
                .split_once(':')
                .map(|(_, rest)| rest.trim())
                .unwrap_or_else(|| line[8..].trim());
            let mut parts = Vec::new();
            if !first_part.is_empty() {
                parts.push(first_part.to_string());
            }
            let mut j = i + 1;
            while j < lines.len() {
                let next = &lines[j];
                let next_lower = next.to_ascii_lowercase();
                if next_lower.starts_with("keywords")
                    || next_lower.contains("©")
                    || next_lower.starts_with("https://doi.org/")
                    || next_lower.starts_with("http://www.sciencedirect.com")
                    || next_lower.starts_with("https://www.sciencedirect.com")
                {
                    break;
                }
                parts.push(next.clone());
                j += 1;
            }
            if !parts.is_empty() {
                abstract_text = Some(parts.join(" "));
            }
            i = j;
            continue;
        }

        if lower.starts_with("keywords") {
            let raw_kw = line
                .split_once(':')
                .map(|(_, rest)| rest.trim())
                .unwrap_or_else(|| line[8..].trim());
            keywords = raw_kw
                .split([';', ','])
                .map(|s| s.trim().trim_end_matches('.').to_string())
                .filter(|s| !s.is_empty())
                .collect();
            i += 1;
            continue;
        }

        // Journal / publication venue line (often contains ", Volume X" or precedes year line)
        if journal_full.is_none()
            && !lower.contains("©")
            && (lower.contains("volume")
                || lower.contains("vol.")
                || lower.contains("journal")
                || lower.contains("pages")
                || extract_year(line).is_none())
        {
            let cleaned = journal_volume_re()
                .captures(line)
                .map(|c| c[1].trim().trim_end_matches(',').trim().to_string())
                .unwrap_or_else(|| line.trim().trim_end_matches(',').trim().to_string());
            if !cleaned.is_empty() {
                journal_full = Some(cleaned);
            }
            if publication_year.is_none() {
                publication_year = extract_year(line);
            }
            i += 1;
            continue;
        }

        if publication_year.is_none() {
            if let Some(y) = extract_year(line) {
                publication_year = Some(y);
                i += 1;
                continue;
            }
        }

        i += 1;
    }

    if title.is_empty() && doi.is_none() && abstract_text.is_none() {
        return None;
    }

    Some(PaperCandidate {
        pmid: None,
        doi,
        title,
        authors,
        journal_full,
        journal_abbr: None,
        publication_year,
        keywords,
        abstract_text,
        extra_fields,
        raw_record: Some(lines.join("\n")),
        source_type: "sciencedirect".into(),
        source_file: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::importers::decode_text_bytes;

    #[test]
    fn parses_windows_crlf_sciencedirect_without_keywords_or_volume() {
        let crlf_bytes = concat!(
            "\u{FEFF}Alice Chen, Bob Wu,\r\n",
            "Graph Neural Networks for Antibiotic Discovery,\r\n",
            "Cell Reports Medicine,\r\n",
            "2025,\r\n",
            "https://doi.org/10.1016/j.xcrm.2025.100001\r\n",
            "Abstract: We identify novel antimicrobial scaffolds using message passing.\r\n",
            "\r\n",
            "Clara Sun, David Gao,\r\n",
            "Multi-Omics Biomarkers in Sepsis,\r\n",
            "Journal of Biomedical Informatics, Volume 150,\r\n",
            "2024,\r\n",
            "Pages 104590,\r\n",
            "ISSN 1532-0464,\r\n",
            "https://doi.org/10.1016/j.jbi.2024.104590\r\n",
            "Abstract: Integrated transcriptomics and metabolomics improve early sepsis triage.\r\n",
            "Keywords: Sepsis; Multi-omics; Biomarkers\r\n",
        )
        .as_bytes();

        let normalized = decode_text_bytes(crlf_bytes);
        let (records, _) = parse_sciencedirect_text(&normalized);

        assert_eq!(records.len(), 2, "must not drop entry missing Volume and Keywords");

        let first = &records[0];
        assert_eq!(first.title, "Graph Neural Networks for Antibiotic Discovery");
        assert_eq!(first.journal_full.as_deref(), Some("Cell Reports Medicine"));
        assert_eq!(first.publication_year, Some(2025));
        assert_eq!(first.doi.as_deref(), Some("10.1016/j.xcrm.2025.100001"));
        assert!(first.abstract_text.as_deref().unwrap().contains("antimicrobial scaffolds"));
        assert!(first.keywords.is_empty());

        let second = &records[1];
        assert_eq!(second.journal_full.as_deref(), Some("Journal of Biomedical Informatics"));
        assert_eq!(second.publication_year, Some(2024));
        assert_eq!(second.keywords, vec!["Sepsis", "Multi-omics", "Biomarkers"]);
    }
}
