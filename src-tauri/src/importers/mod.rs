pub mod bibtex;
pub mod pubmed_local;
pub mod ris;
pub mod sciencedirect;
pub mod wos;

use std::fs;
use std::path::Path;

use crate::error::{AppError, AppResult};
use crate::models::{InspectedImportFile, PaperCandidate};

/// Decodes raw bytes with UTF-8 / UTF-16 LE / UTF-16 BE BOM handling, tolerant
/// GB18030 / UTF-8 lossy fallback, and newline normalization (`\r\n` and `\r` -> `\n`).
pub fn decode_text_bytes(bytes: &[u8]) -> String {
    let decoded = if let Some(rest) = bytes.strip_prefix(&[0xFF, 0xFE]) {
        let (cow, _) = encoding_rs::UTF_16LE.decode_without_bom_handling(rest);
        cow.into_owned()
    } else if let Some(rest) = bytes.strip_prefix(&[0xFE, 0xFF]) {
        let (cow, _) = encoding_rs::UTF_16BE.decode_without_bom_handling(rest);
        cow.into_owned()
    } else {
        let without_bom = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
        match std::str::from_utf8(without_bom) {
            Ok(valid) => valid.to_string(),
            Err(_) => {
                let (cow, _, had_errors) = encoding_rs::GB18030.decode(without_bom);
                if !had_errors {
                    cow.into_owned()
                } else {
                    String::from_utf8_lossy(without_bom).into_owned()
                }
            }
        }
    };
    decoded.replace("\r\n", "\n").replace('\r', "\n")
}

pub fn inspect_file(path_str: &str) -> AppResult<InspectedImportFile> {
    let path = Path::new(path_str);
    if !path.exists() {
        return Err(AppError::NotFound(format!("文件不存在：{path_str}")));
    }
    let metadata = fs::metadata(path)?;
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(path_str)
        .to_string();
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();

    let (detected_source_type, supported, note) = match ext.as_str() {
        "xls" | "xlsx" => ("wos".to_string(), true, Some("Web of Science Excel 表格".into())),
        "nbib" => (
            "pubmed".to_string(),
            true,
            Some("PubMed MEDLINE / NBIB 格式".into()),
        ),
        "ris" => ("ris".to_string(), true, Some("RIS 标准引文格式".into())),
        "bib" => ("bibtex".to_string(), true, Some("BibTeX 引文格式".into())),
        "txt" => {
            let preview = read_preview_text(path, 8192);
            let detected = detect_txt_source(&preview);
            let label = match detected {
                "pubmed" => "识别为 PubMed 导出文本",
                "sciencedirect" => "识别为 ScienceDirect 导出文本",
                "ris" => "识别为 RIS 引文文本",
                "bibtex" => "识别为 BibTeX 文本",
                _ => "纯文本格式（默认按 PubMed 解析，可手动切换）",
            };
            (detected.to_string(), true, Some(label.into()))
        }
        _ => (
            "unknown".to_string(),
            false,
            Some("暂不支持的扩展名，请导入 .xls/.xlsx/.txt/.nbib/.ris/.bib".into()),
        ),
    };

    Ok(InspectedImportFile {
        path: path_str.to_string(),
        file_name,
        size_bytes: metadata.len(),
        detected_source_type,
        supported,
        note,
    })
}

fn read_preview_text(path: &Path, max_bytes: usize) -> String {
    use std::io::Read;
    let Ok(mut file) = fs::File::open(path) else {
        return String::new();
    };
    let mut buf = vec![0u8; max_bytes];
    let n = file.read(&mut buf).unwrap_or(0);
    buf.truncate(n);
    decode_text_bytes(&buf)
}

pub fn detect_txt_source(preview: &str) -> &'static str {
    let trimmed = preview.trim_start();
    // RIS markers
    if trimmed.starts_with("TY  -") || preview.contains("\nTY  -") {
        return "ris";
    }
    // BibTeX markers
    if trimmed.starts_with('@') && preview.contains('{') {
        return "bibtex";
    }
    // PubMed MEDLINE markers
    if pubmed_local::looks_like_medline(preview) {
        return "pubmed";
    }
    // ScienceDirect markers
    let lower = preview.to_ascii_lowercase();
    if lower.contains("https://doi.org/")
        && (lower.contains("sciencedirect")
            || lower.contains("abstract:")
            || lower.contains("keywords:")
            || lower.contains("volume "))
        && !lower.contains("pmid:")
    {
        return "sciencedirect";
    }
    if lower.contains("pmid:") || lower.contains("author information:") {
        return "pubmed";
    }
    if lower.contains("volume ") || lower.contains("keywords:") {
        return "sciencedirect";
    }
    "pubmed"
}

pub fn parse_local_file(
    path_str: &str,
    source_type: &str,
) -> AppResult<(Vec<PaperCandidate>, Vec<String>)> {
    let path = Path::new(path_str);
    if !path.exists() {
        return Err(AppError::NotFound(format!("找不到导入文件：{path_str}")));
    }
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(path_str)
        .to_string();

    let resolved_type = if source_type == "auto" || source_type.trim().is_empty() {
        inspect_file(path_str)?.detected_source_type
    } else {
        source_type.trim().to_ascii_lowercase()
    };

    let (mut records, warnings) = match resolved_type.as_str() {
        "wos" => wos::parse_wos_file(path)?,
        "pubmed" => {
            let bytes = fs::read(path)?;
            let text = decode_text_bytes(&bytes);
            pubmed_local::parse_pubmed_text(&text)
        }
        "sciencedirect" => {
            let bytes = fs::read(path)?;
            let text = decode_text_bytes(&bytes);
            sciencedirect::parse_sciencedirect_text(&text)
        }
        "ris" => {
            let bytes = fs::read(path)?;
            let text = decode_text_bytes(&bytes);
            ris::parse_ris_text(&text)
        }
        "bibtex" => {
            let bytes = fs::read(path)?;
            let text = decode_text_bytes(&bytes);
            bibtex::parse_bibtex_text(&text)
        }
        other => {
            return Err(AppError::Validation(format!(
                "不支持的导入来源类型：{other}"
            )));
        }
    };

    for item in &mut records {
        item.source_type = resolved_type.clone();
        item.source_file = Some(file_name.clone());
    }

    Ok((records, warnings))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_utf16_le_and_be_bom_text_cleanly() {
        let sample = "TY  - JOUR\r\nTI  - 临床医学研究\r\nER  - \r\n";

        // UTF-16 LE with BOM (FF FE)
        let mut le_bytes = vec![0xFFu8, 0xFEu8];
        for unit in sample.encode_utf16() {
            le_bytes.extend_from_slice(&unit.to_le_bytes());
        }
        let decoded_le = decode_text_bytes(&le_bytes);
        assert_eq!(decoded_le, "TY  - JOUR\nTI  - 临床医学研究\nER  - \n");

        // UTF-16 BE with BOM (FE FF)
        let mut be_bytes = vec![0xFEu8, 0xFFu8];
        for unit in sample.encode_utf16() {
            be_bytes.extend_from_slice(&unit.to_be_bytes());
        }
        let decoded_be = decode_text_bytes(&be_bytes);
        assert_eq!(decoded_be, "TY  - JOUR\nTI  - 临床医学研究\nER  - \n");
    }
}
