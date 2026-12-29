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
    // P0-4: Only treat `PM` unconditionally as PMID. For `AN`, only accept explicit `PMID:` prefix
    // or a pure 6..=9 digit ASCII PubMed ID; store Scopus EID / WoS UT / other accession numbers safely in extra_fields.
    let raw_an = first_of(&["AN"]);
    let mut non_pmid_accession: Option<String> = None;
    let pmid = normalize_pmid(first_of(&["PM"]).as_deref()).or_else(|| {
        let an = raw_an.as_deref()?.trim();
        if an.len() >= 5 && an[..5].eq_ignore_ascii_case("pmid:") {
            normalize_pmid(Some(an))
        } else if (6..=9).contains(&an.len()) && an.chars().all(|c| c.is_ascii_digit()) {
            Some(an.to_string())
        } else {
            non_pmid_accession = Some(an.to_string());
            None
        }
    });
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
    // M9: Join all `AB` paragraphs (or `N2` paragraphs if `AB` is absent) instead of truncating at first.
    let join_paragraphs = |tag: &str| -> Option<String> {
        let parts: Vec<&str> = fields
            .get(tag)?
            .iter()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .collect();
        if parts.is_empty() {
            None
        } else {
            Some(parts.join("\n"))
        }
    };
    let abstract_text = join_paragraphs("AB").or_else(|| join_paragraphs("N2"));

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
    if let Some(acc) = non_pmid_accession {
        extra_fields.insert("accessionNumber".into(), Value::String(acc));
    }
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

    #[test]
    fn scopus_ris_accession_numbers_never_collide_as_pmid() {
        let scopus_ris = "\
TY  - JOUR
TI  - First Independent Oncology Paper
AU  - Chen, Li
JF  - Cancer Research
PY  - 2024
AN  - 2-s2.0-85123456789
ER  -

TY  - JOUR
TI  - Second Completely Different Neurology Paper
AU  - Park, Min
JF  - Brain
PY  - 2025
AN  - 2-s2.0-85987654321
ER  -
";
        let (records, _) = parse_ris_text(scopus_ris);
        assert_eq!(records.len(), 2);
        assert_eq!(records[0].pmid, None);
        assert_eq!(records[1].pmid, None);
        assert_eq!(
            records[0].extra_fields.get("accessionNumber").and_then(Value::as_str),
            Some("2-s2.0-85123456789")
        );
        assert_eq!(
            records[1].extra_fields.get("accessionNumber").and_then(Value::as_str),
            Some("2-s2.0-85987654321")
        );

        // Ingest through full 3-tier dedup engine and confirm BOTH remain separate papers!
        let mut conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        crate::db::migrations::run_migrations(&mut conn).unwrap();
        crate::db::seeds::seed_builtin_templates(&mut conn).unwrap();
        let proj = crate::projects::create_project(
            &mut conn,
            crate::models::CreateProjectInput {
                name: "Scopus RIS Test".into(),
                description: "".into(),
                source_mode: Some("local_import".into()),
                template_id: None,
                download_limit: Some(20),
                selected_metrics: vec![],
                ..Default::default()
            },
        )
        .unwrap();
        let stats = crate::dedup::ingest_papers_batch(&mut conn, &proj.id, records).unwrap();
        assert_eq!(stats.inserted_new, 2);
        assert_eq!(stats.deduplicated_merged, 0);
    }

    #[test]
    fn joins_multiple_ab_and_n2_abstract_paragraphs_in_ris() {
        let multi_ab = "\
TY  - JOUR
TI  - Multi-Paragraph Abstract Study
AB  - Background: Gut microbiota regulates immunity.
AB  - Methods: Randomized trial of 120 patients.
AB  - Results: Response rate increased significantly.
ER  -

TY  - JOUR
TI  - Fallback Multi-N2 Study
N2  - First N2 paragraph.
N2  - Second N2 paragraph.
ER  -
";
        let (records, _) = parse_ris_text(multi_ab);
        assert_eq!(records.len(), 2);
        assert_eq!(
            records[0].abstract_text.as_deref(),
            Some("Background: Gut microbiota regulates immunity.\nMethods: Randomized trial of 120 patients.\nResults: Response rate increased significantly.")
        );
        assert_eq!(
            records[1].abstract_text.as_deref(),
            Some("First N2 paragraph.\nSecond N2 paragraph.")
        );
    }
}
