use std::collections::HashMap;
use std::path::Path;

use calamine::{open_workbook_auto, Data, Reader};
use serde_json::{Map, Value};

use crate::dedup::{extract_year, normalize_doi, normalize_pmid};
use crate::error::{AppError, AppResult};
use crate::models::PaperCandidate;

/// Maps normalized lowercase WoS Excel headers to canonical internal field names.
/// Covers all 26 Web of Science columns (7 core + 19 extended).
fn map_wos_header(raw: &str) -> Option<&'static str> {
    let normalized = raw
        .trim()
        .to_ascii_lowercase()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");

    match normalized.as_str() {
        "article title" | "ti" => Some("title"),
        "authors" | "author full names" | "au" | "af" => Some("authors"),
        "source title" | "so" => Some("journal"),
        "journal abbreviation" | "journal iso abbreviation" | "j9" | "ji" => Some("journalAbbr"),
        "publication year" | "py" => Some("publicationYear"),
        "doi" | "di" => Some("doi"),
        "abstract" | "ab" => Some("abstractText"),
        "author keywords" | "keywords plus" | "de" => Some("keywords"),
        // 19 extended fields
        "publication type" | "pt" => Some("publicationType"),
        "document type" | "dt" => Some("documentType"),
        "publication date" | "pd" => Some("publicationDate"),
        "volume" | "vl" => Some("volume"),
        "issue" | "is" => Some("issue"),
        "start page" | "bp" => Some("startPage"),
        "end page" | "ep" => Some("endPage"),
        "article number" | "ar" => Some("articleNumber"),
        "issn" | "sn" => Some("issn"),
        "eissn" | "ei" => Some("eissn"),
        "isbn" | "bn" => Some("isbn"),
        "language" | "la" => Some("language"),
        "times cited, wos core" | "times cited, all databases" | "tc" => Some("timesCited"),
        "conference title" | "ct" => Some("conferenceTitle"),
        "conference date" | "cy" => Some("conferenceDate"),
        "conference location" | "cl" => Some("conferenceLocation"),
        "ut (unique wos id)" | "ut (unique id)" | "ut" => Some("ut"),
        "pubmed id" | "pm" => Some("pubmedId"),
        "doi link" | "dl" => Some("doiLink"),
        _ => None,
    }
}

fn cell_to_string(cell: &Data) -> String {
    match cell {
        Data::Empty => String::new(),
        Data::String(s) => s.trim().to_string(),
        Data::Int(i) => i.to_string(),
        Data::Float(f) => {
            if f.fract() == 0.0 && f.abs() < (i64::MAX as f64) {
                (*f as i64).to_string()
            } else {
                f.to_string()
            }
        }
        Data::Bool(b) => b.to_string(),
        Data::DateTime(dt) => dt.to_string(),
        Data::DateTimeIso(s) | Data::DurationIso(s) => s.trim().to_string(),
        Data::Error(_) => String::new(),
    }
}

fn split_semicolon_list(raw: &str) -> Vec<String> {
    raw.split([';', '\n'])
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect()
}

pub fn parse_wos_file(path: &Path) -> AppResult<(Vec<PaperCandidate>, Vec<String>)> {
    let mut workbook = open_workbook_auto(path).map_err(|err| {
        AppError::Validation(format!(
            "无法读取 Web of Science Excel 文件（仅支持 .xls / .xlsx）：{err}"
        ))
    })?;

    let sheet_names = workbook.sheet_names();
    let Some(first_sheet) = sheet_names.first().cloned() else {
        return Ok((vec![], vec!["Excel 文件中不包含任何工作表".into()]));
    };

    let range = workbook
        .worksheet_range(&first_sheet)
        .map_err(|err| AppError::Validation(format!("读取工作表失败：{err}")))?;

    let mut rows_iter = range.rows();
    let Some(header_row) = rows_iter.next() else {
        return Ok((vec![], vec!["Excel 工作表为空".into()]));
    };

    let mut col_map: HashMap<usize, &'static str> = HashMap::new();
    let mut author_full_col: Option<usize> = None;
    for (idx, cell) in header_row.iter().enumerate() {
        let header = cell_to_string(cell);
        let lower = header.trim().to_ascii_lowercase();
        if lower == "author full names" || lower == "af" {
            author_full_col = Some(idx);
        }
        if let Some(mapped) = map_wos_header(&header) {
            col_map.insert(idx, mapped);
        }
    }

    if col_map.is_empty() {
        return Ok((
            vec![],
            vec!["未能识别任何 Web of Science 标准表头列（如 Article Title / Authors / Source Title）".into()],
        ));
    }

    let mut records = Vec::new();
    let mut warnings = Vec::new();

    for (row_offset, row) in rows_iter.enumerate() {
        let mut title = String::new();
        let mut authors: Vec<String> = Vec::new();
        let mut journal_full: Option<String> = None;
        let mut journal_abbr: Option<String> = None;
        let mut publication_year: Option<i64> = None;
        let mut doi: Option<String> = None;
        let mut pmid: Option<String> = None;
        let mut abstract_text: Option<String> = None;
        let mut keywords: Vec<String> = Vec::new();
        let mut extra_fields = Map::new();
        let mut has_any = false;

        for (&col_idx, &field_name) in &col_map {
            let Some(cell) = row.get(col_idx) else {
                continue;
            };
            let val = cell_to_string(cell);
            if val.is_empty() {
                continue;
            }
            has_any = true;

            match field_name {
                "title" => title = val,
                "authors" => {
                    // Prefer Author Full Names column if both exist
                    if Some(col_idx) == author_full_col || authors.is_empty() {
                        authors = split_semicolon_list(&val);
                    }
                }
                "journal" => journal_full = Some(val),
                "journalAbbr" => journal_abbr = Some(val),
                "publicationYear" => publication_year = extract_year(&val),
                "doi" => {
                    if let Some(norm) = normalize_doi(Some(&val)) {
                        doi = Some(norm);
                    } else {
                        extra_fields.insert("rawDoi".into(), Value::String(val));
                    }
                }
                "abstractText" => abstract_text = Some(val),
                "keywords" => {
                    for kw in split_semicolon_list(&val) {
                        if !keywords.iter().any(|k| k.eq_ignore_ascii_case(&kw)) {
                            keywords.push(kw);
                        }
                    }
                }
                "pubmedId" => {
                    pmid = normalize_pmid(Some(&val));
                    extra_fields.insert("pubmedId".into(), Value::String(val));
                }
                other => {
                    extra_fields.insert(other.to_string(), Value::String(val));
                }
            }
        }

        if !has_any {
            continue;
        }
        if publication_year.is_none() {
            if let Some(pd) = extra_fields.get("publicationDate").and_then(Value::as_str) {
                publication_year = extract_year(pd);
            }
        }
        if title.is_empty() && doi.is_none() && pmid.is_none() {
            warnings.push(format!("第 {} 行缺少标题和标识号，已跳过", row_offset + 2));
            continue;
        }

        records.push(PaperCandidate {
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
            raw_record: None,
            source_type: "wos".into(),
            source_file: None,
        });
    }

    Ok((records, warnings))
}

#[cfg(test)]
mod tests {
    use super::*;
    use rust_xlsxwriter::Workbook;
    use tempfile::tempdir;

    #[test]
    fn parses_real_wos_xlsx_with_core_and_extended_fields() {
        let dir = tempdir().unwrap();
        let file_path = dir.path().join("wos_export.xlsx");

        let mut wb = Workbook::new();
        let sheet = wb.add_worksheet();
        let headers = [
            "  Article Title ",
            "Authors",
            "Source Title",
            "Journal ISO Abbreviation",
            "Publication Year",
            "DOI",
            "Abstract",
            "Author Keywords",
            "Document Type",
            "Volume",
            "Issue",
            "Start Page",
            "End Page",
            "ISSN",
            "Times Cited, WoS Core",
            "UT (Unique ID)",
            "Pubmed Id",
        ];
        for (c, h) in headers.iter().enumerate() {
            sheet.write_string(0, c as u16, *h).unwrap();
        }
        sheet.write_string(1, 0, "Transformer Models in Precision Oncology").unwrap();
        sheet.write_string(1, 1, "Chen, Wei; Lin, Mei").unwrap();
        sheet.write_string(1, 2, "Nature Medicine").unwrap();
        sheet.write_string(1, 3, "Nat Med").unwrap();
        sheet.write_number(1, 4, 2024.0).unwrap();
        sheet.write_string(1, 5, "https://doi.org/10.1038/s41591-024-0001").unwrap();
        sheet.write_string(1, 6, "We evaluate foundation models across 12 cohorts.").unwrap();
        sheet.write_string(1, 7, "Oncology; Foundation Model").unwrap();
        sheet.write_string(1, 8, "Article").unwrap();
        sheet.write_number(1, 9, 30.0).unwrap();
        sheet.write_number(1, 10, 4.0).unwrap();
        sheet.write_string(1, 11, "101").unwrap();
        sheet.write_string(1, 12, "115").unwrap();
        sheet.write_string(1, 13, "1078-8956").unwrap();
        sheet.write_number(1, 14, 42.0).unwrap();
        sheet.write_string(1, 15, "WOS:001234567800001").unwrap();
        sheet.write_number(1, 16, 38456789.0).unwrap();
        wb.save(&file_path).unwrap();

        let (records, warnings) = parse_wos_file(&file_path).unwrap();
        assert!(warnings.is_empty());
        assert_eq!(records.len(), 1);
        let rec = &records[0];
        assert_eq!(rec.title, "Transformer Models in Precision Oncology");
        assert_eq!(rec.authors, vec!["Chen, Wei", "Lin, Mei"]);
        assert_eq!(rec.journal_full.as_deref(), Some("Nature Medicine"));
        assert_eq!(rec.journal_abbr.as_deref(), Some("Nat Med"));
        assert_eq!(rec.publication_year, Some(2024));
        assert_eq!(rec.doi.as_deref(), Some("10.1038/s41591-024-0001"));
        assert_eq!(rec.pmid.as_deref(), Some("38456789"));
        assert_eq!(rec.keywords, vec!["Oncology", "Foundation Model"]);
        assert_eq!(
            rec.extra_fields.get("timesCited").and_then(Value::as_str),
            Some("42")
        );
        assert_eq!(
            rec.extra_fields.get("ut").and_then(Value::as_str),
            Some("WOS:001234567800001")
        );
    }
}
