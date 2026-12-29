use std::collections::HashMap;

use serde_json::{Map, Value};

use crate::dedup::{extract_year, normalize_doi, normalize_pmid};
use crate::models::PaperCandidate;

pub fn parse_bibtex_text(text: &str) -> (Vec<PaperCandidate>, Vec<String>) {
    let mut records = Vec::new();
    let chars: Vec<char> = text.chars().collect();
    let n = chars.len();
    let mut i = 0usize;

    while i < n {
        if chars[i] != '@' {
            i += 1;
            continue;
        }
        let entry_start = i;
        i += 1;

        // Parse entry type
        let type_start = i;
        while i < n && (chars[i].is_ascii_alphanumeric() || chars[i] == '_') {
            i += 1;
        }
        let entry_type: String = chars[type_start..i].iter().collect();
        let entry_type_lower = entry_type.to_ascii_lowercase();

        skip_ws(&chars, &mut i);
        if i >= n || (chars[i] != '{' && chars[i] != '(') {
            continue;
        }
        let open_delim = chars[i];
        let close_delim = if open_delim == '{' { '}' } else { ')' };
        i += 1;

        let body_start = i;
        let mut depth = 1usize;
        let mut in_quotes = false;
        while i < n && depth > 0 {
            let ch = chars[i];
            if ch == '\\' && i + 1 < n {
                i += 2;
                continue;
            }
            if ch == '"' && depth == 1 {
                in_quotes = !in_quotes;
            } else if !in_quotes {
                if ch == open_delim {
                    depth += 1;
                } else if ch == close_delim {
                    depth -= 1;
                }
            }
            i += 1;
        }
        let closed = depth == 0;
        let body_end = if closed { i.saturating_sub(1) } else { i };
        let raw_entry: String = chars.get(entry_start..i).unwrap_or(&[]).iter().collect();

        if matches!(entry_type_lower.as_str(), "comment" | "preamble" | "string") {
            continue;
        }

        let body = chars.get(body_start..body_end).unwrap_or(&[]);
        if let Some(cand) = parse_bibtex_entry(&entry_type_lower, body, &raw_entry) {
            records.push(cand);
        }
    }

    (records, vec![])
}

fn skip_ws(chars: &[char], i: &mut usize) {
    while *i < chars.len() && chars[*i].is_whitespace() {
        *i += 1;
    }
}

fn parse_bibtex_entry(
    entry_type: &str,
    body: &[char],
    raw_entry: &str,
) -> Option<PaperCandidate> {
    let n = body.len();
    let mut i = 0usize;
    skip_ws(body, &mut i);

    // Read citation key up to first comma
    let key_start = i;
    while i < n && body[i] != ',' {
        i += 1;
    }
    let cite_key: String = body[key_start..i].iter().collect::<String>().trim().to_string();
    if i < n && body[i] == ',' {
        i += 1;
    }

    let mut fields: HashMap<String, String> = HashMap::new();

    while i < n {
        skip_ws(body, &mut i);
        if i >= n {
            break;
        }
        if body[i] == ',' {
            i += 1;
            continue;
        }

        // Field name
        let name_start = i;
        while i < n && (body[i].is_ascii_alphanumeric() || matches!(body[i], '_' | '-' | '.')) {
            i += 1;
        }
        let field_name: String = body[name_start..i]
            .iter()
            .collect::<String>()
            .trim()
            .to_ascii_lowercase();

        skip_ws(body, &mut i);
        if i >= n || body[i] != '=' {
            // Skip to next comma to recover
            while i < n && body[i] != ',' {
                i += 1;
            }
            continue;
        }
        i += 1; // skip '='
        skip_ws(body, &mut i);
        if i >= n {
            break;
        }

        // Parse value (supports concatenation with `#`)
        let mut value_parts = Vec::new();
        loop {
            skip_ws(body, &mut i);
            if i >= n {
                break;
            }
            let part = if body[i] == '{' {
                i += 1;
                let start = i;
                let mut depth = 1usize;
                while i < n && depth > 0 {
                    if body[i] == '\\' && i + 1 < n {
                        i += 2;
                        continue;
                    }
                    if body[i] == '{' {
                        depth += 1;
                    } else if body[i] == '}' {
                        depth -= 1;
                    }
                    i += 1;
                }
                let end = if depth == 0 { i.saturating_sub(1) } else { i };
                body.get(start..end).unwrap_or(&[]).iter().collect::<String>()
            } else if body[i] == '"' {
                i += 1;
                let start = i;
                let mut depth = 0usize;
                let mut closed = false;
                while i < n {
                    if body[i] == '\\' && i + 1 < n {
                        i += 2;
                        continue;
                    }
                    if body[i] == '{' {
                        depth += 1;
                    } else if body[i] == '}' && depth > 0 {
                        depth -= 1;
                    } else if body[i] == '"' && depth == 0 {
                        closed = true;
                        i += 1;
                        break;
                    }
                    i += 1;
                }
                let end = if closed { i.saturating_sub(1) } else { i };
                body.get(start..end).unwrap_or(&[]).iter().collect::<String>()
            } else {
                let start = i;
                while i < n && body[i] != ',' && body[i] != '#' {
                    i += 1;
                }
                body.get(start..i)
                    .unwrap_or(&[])
                    .iter()
                    .collect::<String>()
                    .trim()
                    .to_string()
            };
            value_parts.push(part);

            skip_ws(body, &mut i);
            if i < n && body[i] == '#' {
                i += 1;
                continue;
            }
            if i < n && body[i] == ',' {
                i += 1;
            }
            break;
        }

        if !field_name.is_empty() {
            let preserve_dashes = matches!(field_name.as_str(), "doi" | "pmid" | "url");
            let cleaned = clean_latex_with_options(&value_parts.join(""), preserve_dashes);
            if !cleaned.is_empty() {
                fields.insert(field_name, cleaned);
            }
        }
    }

    let title = fields.get("title").cloned().unwrap_or_default();
    let doi = normalize_doi(fields.get("doi").map(String::as_str));
    let pmid = normalize_pmid(fields.get("pmid").map(String::as_str));
    if title.is_empty() && doi.is_none() && pmid.is_none() {
        return None;
    }

    let authors = fields
        .get("author")
        .map(|s| split_bibtex_authors(s))
        .unwrap_or_default();

    let journal_full = fields
        .get("journal")
        .or_else(|| fields.get("booktitle"))
        .cloned();
    let publication_year = fields.get("year").and_then(|y| extract_year(y));
    let abstract_text = fields.get("abstract").cloned();
    let keywords = fields
        .get("keywords")
        .map(|s| {
            s.split([';', ','])
                .map(str::trim)
                .filter(|k| !k.is_empty())
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();

    let mut extra_fields = Map::new();
    extra_fields.insert("bibtexType".into(), Value::String(entry_type.to_string()));
    if !cite_key.is_empty() {
        extra_fields.insert("citeKey".into(), Value::String(cite_key));
    }
    for (k, target) in [
        ("volume", "volume"),
        ("number", "issue"),
        ("pages", "pages"),
        ("issn", "issn"),
        ("publisher", "publisher"),
        ("url", "url"),
    ] {
        if let Some(v) = fields.get(k) {
            extra_fields.insert(target.into(), Value::String(v.clone()));
        }
    }

    Some(PaperCandidate {
        pmid,
        doi,
        title,
        authors,
        journal_full,
        journal_abbr: None,
        publication_year,
        keywords,
        abstract_text,
        extra_fields,
        raw_record: Some(raw_entry.to_string()),
        source_type: "bibtex".into(),
        source_file: None,
    })
}

fn split_bibtex_authors(raw: &str) -> Vec<String> {
    let mut authors = Vec::new();
    let mut current = String::new();
    let tokens: Vec<&str> = raw.split_whitespace().collect();
    for tok in tokens {
        if tok.eq_ignore_ascii_case("and") {
            let trimmed = current.trim();
            if !trimmed.is_empty() {
                authors.push(trimmed.to_string());
            }
            current.clear();
        } else {
            if !current.is_empty() {
                current.push(' ');
            }
            current.push_str(tok);
        }
    }
    let trimmed = current.trim();
    if !trimmed.is_empty() {
        authors.push(trimmed.to_string());
    }
    authors
}

pub fn clean_latex(raw: &str) -> String {
    clean_latex_with_options(raw, false)
}

pub fn clean_latex_with_options(raw: &str, preserve_dashes: bool) -> String {
    let mut s = raw
        .replace("\\&", "&")
        .replace("\\%", "%")
        .replace("\\_", "_")
        .replace("\\#", "#")
        .replace("\\'e", "é")
        .replace("\\\"o", "ö")
        .replace("\\\"u", "ü")
        .replace("\\\"a", "ä")
        .replace("\\~n", "ñ");

    if !preserve_dashes {
        s = s.replace("---", "—").replace("--", "–");
    }

    // Strip protective braces
    s = s.replace(['{', '}'], "");
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_bibtex_with_nested_braces_latex_escapes_and_and_authors() {
        let bib = r#"
@comment{ignore me}
@article{zhang2025crispr,
  title = {{CRISPR-Cas9} \& {Prime Editing} in {Hepatic} Repair},
  author = {Zhang, Wei and M{\"o}ller, Anna and O'Brien, Liam},
  journal = "Nature Genetics",
  year = 2025,
  volume = {57},
  pages = {120--134},
  doi = {10.1038/s41588-025-0099-1},
  pmid = {39900111},
  abstract = {We demonstrate durable editing across 400--500 primary hepatocytes.},
  keywords = {CRISPR; Prime editing; Gene therapy}
}
"#;
        let (records, _) = parse_bibtex_text(bib);
        assert_eq!(records.len(), 1);
        let r = &records[0];
        assert_eq!(r.title, "CRISPR-Cas9 & Prime Editing in Hepatic Repair");
        assert_eq!(
            r.authors,
            vec!["Zhang, Wei", "Möller, Anna", "O'Brien, Liam"]
        );
        assert_eq!(r.journal_full.as_deref(), Some("Nature Genetics"));
        assert_eq!(r.publication_year, Some(2025));
        assert_eq!(r.doi.as_deref(), Some("10.1038/s41588-025-0099-1"));
        assert_eq!(r.pmid.as_deref(), Some("39900111"));
        assert_eq!(
            r.abstract_text.as_deref(),
            Some("We demonstrate durable editing across 400–500 primary hepatocytes.")
        );
        assert_eq!(r.keywords, vec!["CRISPR", "Prime editing", "Gene therapy"]);
    }

    #[test]
    fn truncated_or_malformed_bibtex_never_panics_and_doi_keeps_double_dashes() {
        for bad in [
            "@article{",
            "@article{k, title = {",
            "@article{k, title = \"",
            "@article{k, title = {Unclosed",
            "@article{k, title = \"Unclosed",
        ] {
            let (_recs, _warns) = parse_bibtex_text(bad);
        }

        let bib_with_dashes = r#"
@article{dash2025,
  title = {Range 10--20 Study},
  doi = {10.1000/abc--def---ghi},
  url = {https://example.org/a--b}
}
"#;
        let (recs, _) = parse_bibtex_text(bib_with_dashes);
        assert_eq!(recs.len(), 1);
        assert_eq!(recs[0].doi.as_deref(), Some("10.1000/abc--def---ghi"));
        assert_eq!(
            recs[0].extra_fields.get("url").and_then(Value::as_str),
            Some("https://example.org/a--b")
        );
        assert_eq!(recs[0].title, "Range 10–20 Study");
    }
}
