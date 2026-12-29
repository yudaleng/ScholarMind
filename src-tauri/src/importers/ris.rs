use std::collections::HashMap;
use std::sync::OnceLock;

use regex::Regex;
use serde_json::{Map, Value};

use crate::dedup::{extract_year, normalize_doi, normalize_pmid};
use crate::models::PaperCandidate;

fn ris_line_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^([A-Z0-9]{2})\s{1,2}-\s?(.*)$").unwrap())
}

pub fn parse_ris_text(text: &str) -> (Vec<PaperCandidate>, Vec<String>) {
    let re = ris_line_re();
    let mut records = Vec::new();
    let mut current: HashMap<String, Vec<String>> = HashMap::new();
    let mut current_raw: Vec<String> = Vec::new();
    let mut current_tag: Option<String> = None;

    let flush = |fields: &mut HashMap<String, Vec<String>>,
                 raw: &mut Vec<String>,
                 out: &mut Vec<PaperCandidate>| {
        if fields.is_empty() {
            raw.clear();
            return;
        }
        if let Some(cand) = ris_map_to_candidate(fields, &raw.join("\n")) {
            out.push(cand);
        }
        fields.clear();
        raw.clear();
    };

    for line in text.lines() {
        if line.trim().is_empty() {
            continue;
        }
        if let Some(caps) = re.captures(line) {
            let tag = caps[1].to_string();
            let val = caps[2].trim().to_string();

            if tag == "TY" && !current.is_empty() {
                flush(&mut current, &mut current_raw, &mut records);
            }
            current_raw.push(line.to_string());

            if tag == "ER" {
                flush(&mut current, &mut current_raw, &mut records);
                current_tag = None;
                continue;
            }

            current.entry(tag.clone()).or_default().push(val);
            current_tag = Some(tag);
        } else if let Some(tag) = &current_tag {
            current_raw.push(line.to_string());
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

fn ris_map_to_candidate(
    fields: &HashMap<String, Vec<String>>,
    raw: &str,
) -> Option<PaperCandidate> {
    let first_of = |tags: &[&str]| -> Option<String> {
        for tag in tags {
            if let Some(val) = fields
                .get(*tag)
                .and_then(|v| v.first())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
            {
                return Some(val);
            }
        }
        None
    };

    let title = first_of(&["TI", "T1", "CT"]).unwrap_or_default();
    let doi = normalize_doi(first_of(&["DO", "DI"]).as_deref());
    let pmid = normalize_pmid(first_of(&["PM", "AN"]).as_deref());
    if title.is_empty() && doi.is_none() && pmid.is_none() {
        return None;
    }

    let mut authors = Vec::new();
    for tag in ["AU", "A1"] {
        if let Some(list) = fields.get(tag) {
            for a in list {
                let trimmed = a.trim();
                if !trimmed.is_empty() && !authors.iter().any(|x: &String| x == trimmed) {
                    authors.push(trimmed.to_string());
                }
            }
        }
    }

    let journal_full = first_of(&["JF", "T2"]);
    let journal_abbr = first_of(&["JO", "JA"]);
    let publication_year = first_of(&["PY", "Y1", "DA"]).and_then(|s| extract_year(&s));
    let abstract_text = first_of(&["AB", "N2"]);

    let mut keywords = Vec::new();
    if let Some(list) = fields.get("KW") {
        for kw in list {
            for piece in kw.split([';', ',']) {
                let trimmed = piece.trim();
                if !trimmed.is_empty()
                    && !keywords.iter().any(|k: &String| k.eq_ignore_ascii_case(trimmed))
                {
                    keywords.push(trimmed.to_string());
                }
            }
        }
    }

    let mut extra_fields = Map::new();
    for (tag, key) in [
        ("TY", "publicationType"),
        ("SN", "issn"),
        ("VL", "volume"),
        ("IS", "issue"),
        ("SP", "startPage"),
        ("EP", "endPage"),
    ] {
        if let Some(val) = first_of(&[tag]) {
            extra_fields.insert(key.into(), Value::String(val));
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
        raw_record: Some(raw.to_string()),
        source_type: "ris".into(),
        source_file: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ris_records_with_continuations_and_full_vs_abbr_journal() {
        let ris = "\
TY  - JOUR
TI  - Large Language Models for Systematic Literature
      Screening in Biomedicine
AU  - Zhao, Rui
AU  - Patel, Maya
JF  - Journal of the American Medical Informatics Association
JO  - J Am Med Inform Assoc
PY  - 2024/05/12/
DO  - 10.1093/jamia/ocae012
AB  - We benchmark open-weight LLMs on 10 systematic review datasets.
KW  - Systematic review
KW  - Large language models
AN  - 38771234
SN  - 1067-5027
VL  - 31
IS  - 5
SP  - 1100
EP  - 1112
ER  -
";
        let (records, _) = parse_ris_text(ris);
        assert_eq!(records.len(), 1);
        let r = &records[0];
        assert_eq!(
            r.title,
            "Large Language Models for Systematic Literature Screening in Biomedicine"
        );
        assert_eq!(r.authors, vec!["Zhao, Rui", "Patel, Maya"]);
        assert_eq!(
            r.journal_full.as_deref(),
            Some("Journal of the American Medical Informatics Association")
        );
        assert_eq!(r.journal_abbr.as_deref(), Some("J Am Med Inform Assoc"));
        assert_eq!(r.publication_year, Some(2024));
        assert_eq!(r.doi.as_deref(), Some("10.1093/jamia/ocae012"));
        assert_eq!(r.pmid.as_deref(), Some("38771234"));
        assert_eq!(r.keywords, vec!["Systematic review", "Large language models"]);
        assert_eq!(
            r.extra_fields.get("issn").and_then(Value::as_str),
            Some("1067-5027")
        );
    }
}
