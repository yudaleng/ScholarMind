use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::Path;

use rusqlite::Connection;
use rust_xlsxwriter::{Color, Format, FormatUnderline, Url, Workbook};

use crate::easyscholar::{metric_catalog, recommended_metric_keys};
use crate::error::{AppError, AppResult};
use crate::models::{
    ExportProjectPapersRequest, ExportResultDto, ProjectPaperFilter, TemplateDto,
};
use crate::projects;
use crate::review::{query_hydrated_project_papers, HydratedProjectPaper};
use crate::templates;

pub const EXCEL_MAX_CELL_CHARS: usize = 32_767;
const UTF8_BOM: &[u8] = &[0xEF, 0xBB, 0xBF];

/// Splits an arbitrarily long UTF-8 string into chunks of at most `max_chars` Unicode scalar values
/// in strictly linear O(N) time with a single pass over `char_indices()`.
pub fn split_text_linear(text: &str, max_chars: usize) -> Vec<&str> {
    if text.is_empty() || max_chars == 0 {
        return vec![""];
    }
    let mut chunks = Vec::new();
    let mut chunk_start = 0usize;
    let mut char_count = 0usize;

    for (byte_idx, _) in text.char_indices() {
        if char_count == max_chars {
            chunks.push(&text[chunk_start..byte_idx]);
            chunk_start = byte_idx;
            char_count = 0;
        }
        char_count += 1;
    }

    if chunk_start < text.len() || chunks.is_empty() {
        chunks.push(&text[chunk_start..]);
    }
    chunks
}

fn screening_status_cn(status: &str) -> &'static str {
    match status {
        "include" => "纳入",
        "exclude" => "排除",
        "maybe" => "待定",
        _ => "未筛",
    }
}

fn analysis_status_cn(item: &HydratedProjectPaper) -> String {
    let base = match item.analysis_status.as_str() {
        "reused_cache" => "已成功（复用缓存）",
        "succeeded" => "已成功",
        "failed" => "失败",
        "unknown_billed" => "结果未知（可能已计费）",
        "running" => "运行中",
        _ => "待分析",
    };
    if item.is_edited {
        format!("{base} · 已人工修订")
    } else {
        base.to_string()
    }
}

#[derive(Debug, Clone)]
enum ExportColumn {
    Title,
    TitleZh,
    Authors,
    Journal,
    PublicationYear,
    Doi,
    Pmid,
    AbstractText,
    AbstractZh,
    ScreeningStatus,
    ScreeningNote,
    Metric { key: String, label: String },
    AiStatus,
    AiRaw,
    AiField { key: String, label: String },
    SourceType,
}

impl ExportColumn {
    fn header(&self) -> String {
        match self {
            Self::Title => "标题".into(),
            Self::TitleZh => "标题翻译".into(),
            Self::Authors => "作者".into(),
            Self::Journal => "期刊".into(),
            Self::PublicationYear => "发表年份".into(),
            Self::Doi => "DOI".into(),
            Self::Pmid => "PMID".into(),
            Self::AbstractText => "摘要".into(),
            Self::AbstractZh => "摘要翻译".into(),
            Self::ScreeningStatus => "初筛状态".into(),
            Self::ScreeningNote => "初筛备注".into(),
            Self::Metric { label, .. } => label.clone(),
            Self::AiStatus => "AI分析状态".into(),
            Self::AiRaw => "AI原始分析".into(),
            Self::AiField { label, .. } => label.clone(),
            Self::SourceType => "数据来源".into(),
        }
    }

    fn key_id(&self) -> String {
        match self {
            Self::Title => "title".into(),
            Self::TitleZh => "meta:title_zh".into(),
            Self::Authors => "authors".into(),
            Self::Journal => "journal".into(),
            Self::PublicationYear => "publication_year".into(),
            Self::Doi => "doi".into(),
            Self::Pmid => "pmid".into(),
            Self::AbstractText => "abstract_text".into(),
            Self::AbstractZh => "meta:abstract_zh".into(),
            Self::ScreeningStatus => "screening_status".into(),
            Self::ScreeningNote => "screening_note".into(),
            Self::Metric { key, .. } => format!("metric:{key}"),
            Self::AiStatus => "ai_status".into(),
            Self::AiRaw => "ai_raw".into(),
            Self::AiField { key, .. } => format!("ai:{key}"),
            Self::SourceType => "source_type".into(),
        }
    }

    fn value_for(&self, item: &HydratedProjectPaper) -> String {
        match self {
            Self::Title => item.title.clone(),
            Self::TitleZh => item.title_zh.clone().unwrap_or_default(),
            Self::Authors => item.authors.join("; "),
            Self::Journal => item
                .journal_full
                .clone()
                .or_else(|| item.journal_abbr.clone())
                .unwrap_or_default(),
            Self::PublicationYear => item
                .publication_year
                .map(|y| y.to_string())
                .unwrap_or_default(),
            Self::Doi => item.doi.clone().unwrap_or_default(),
            Self::Pmid => item.pmid.clone().unwrap_or_default(),
            Self::AbstractText => item.abstract_text.clone().unwrap_or_default(),
            Self::AbstractZh => item.abstract_zh.clone().unwrap_or_default(),
            Self::ScreeningStatus => screening_status_cn(&item.screening_status).into(),
            Self::ScreeningNote => item.screening_note.clone().unwrap_or_default(),
            Self::Metric { key, .. } => item.all_metrics.get(key).cloned().unwrap_or_default(),
            Self::AiStatus => analysis_status_cn(item),
            Self::AiRaw => item.raw_response.clone().unwrap_or_default(),
            Self::AiField { key, .. } => {
                item.effective_fields.get(key).cloned().unwrap_or_default()
            }
            Self::SourceType => item.source_type.clone(),
        }
    }
}

fn build_export_columns(
    selected_metrics: &[String],
    template: Option<&TemplateDto>,
    rows: &[HydratedProjectPaper],
    requested_columns: &[String],
) -> Vec<ExportColumn> {
    let catalog = metric_catalog();
    let catalog_map: HashMap<String, String> = catalog
        .iter()
        .map(|m| (m.key.clone(), m.label.clone()))
        .collect();

    let mut all_cols = vec![
        ExportColumn::Title,
        ExportColumn::TitleZh,
        ExportColumn::Authors,
        ExportColumn::Journal,
        ExportColumn::PublicationYear,
        ExportColumn::Doi,
        ExportColumn::Pmid,
        ExportColumn::AbstractText,
        ExportColumn::AbstractZh,
        ExportColumn::ScreeningStatus,
        ExportColumn::ScreeningNote,
    ];

    // Dynamic EasyScholar metrics:
    // 1) Include project's configured metrics (or recommended 6 when project has none & export is unfiltered)
    // 2) Always include any `metric:<key>` explicitly requested in `requested_columns` (or all 41 on `metrics_all`),
    //    even if `project.selected_metrics` is empty!
    let mut seen_metric_keys = HashSet::new();
    let base_metric_keys: Vec<String> = if !selected_metrics.is_empty() {
        selected_metrics.to_vec()
    } else if requested_columns.is_empty() {
        recommended_metric_keys()
    } else {
        vec![]
    };
    for key in base_metric_keys {
        if seen_metric_keys.insert(key.clone()) {
            let label = catalog_map
                .get(&key)
                .cloned()
                .unwrap_or_else(|| key.clone());
            all_cols.push(ExportColumn::Metric { key, label });
        }
    }

    if requested_columns.iter().any(|c| c == "metrics_all") {
        for m in &catalog {
            if seen_metric_keys.insert(m.key.clone()) {
                all_cols.push(ExportColumn::Metric {
                    key: m.key.clone(),
                    label: m.label.clone(),
                });
            }
        }
    } else {
        for req in requested_columns {
            if let Some(raw_key) = req.strip_prefix("metric:") {
                let key = raw_key.trim();
                if !key.is_empty() && seen_metric_keys.insert(key.to_string()) {
                    let label = catalog_map
                        .get(key)
                        .cloned()
                        .unwrap_or_else(|| key.to_string());
                    all_cols.push(ExportColumn::Metric {
                        key: key.to_string(),
                        label,
                    });
                }
            }
        }
    }

    // AI fallback status & raw response columns
    all_cols.push(ExportColumn::AiStatus);
    all_cols.push(ExportColumn::AiRaw);

    // Dynamic AI structured fields ordered by bound template + any extra keys present in rows
    let mut seen_ai_keys = HashSet::new();
    if let Some(tpl) = template {
        for f in &tpl.fields {
            if seen_ai_keys.insert(f.key.clone()) {
                all_cols.push(ExportColumn::AiField {
                    key: f.key.clone(),
                    label: f.label.clone(),
                });
            }
        }
    }
    let mut extra_ai_keys: Vec<String> = rows
        .iter()
        .flat_map(|r| r.effective_fields.keys().cloned())
        .filter(|k| !seen_ai_keys.contains(k))
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    extra_ai_keys.sort();
    for k in extra_ai_keys {
        all_cols.push(ExportColumn::AiField {
            key: k.clone(),
            label: k,
        });
    }

    all_cols.push(ExportColumn::SourceType);

    if requested_columns.is_empty() {
        return all_cols;
    }

    let wanted: HashSet<&str> = requested_columns.iter().map(String::as_str).collect();
    let filtered: Vec<ExportColumn> = all_cols
        .into_iter()
        .filter(|c| {
            let id = c.key_id();
            wanted.contains(id.as_str())
                || (id.starts_with("metric:") && wanted.contains("metrics_all"))
                || (id.starts_with("ai:") && wanted.contains("ai_fields_all"))
        })
        .collect();

    if filtered.is_empty() {
        vec![ExportColumn::Title]
    } else {
        filtered
    }
}

pub fn export_project_papers(
    conn: &Connection,
    request: &ExportProjectPapersRequest,
) -> AppResult<ExportResultDto> {
    let output_path = request.output_path.trim();
    if output_path.is_empty() {
        return Err(AppError::Validation("导出目标文件路径不能为空".into()));
    }
    if let Some(parent) = Path::new(output_path).parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)?;
        }
    }

    let project = projects::get_project_summary(conn, &request.project_id)?;
    let template = match &project.template_id {
        Some(tid) => templates::get_template_including_deleted(conn, tid).ok(),
        None => None,
    };

    let rows = match request.scope.trim() {
        "filtered" => {
            let filter = request.filter.clone().unwrap_or_default();
            query_hydrated_project_papers(conn, &request.project_id, &filter)?
        }
        "selected" => {
            let selected_set: HashSet<&str> = request
                .selected_paper_ids
                .iter()
                .map(String::as_str)
                .collect();
            // L5: Respect current table sort order when exporting selected rows.
            let sort_only_filter = ProjectPaperFilter {
                sort_by: request.filter.as_ref().and_then(|f| f.sort_by.clone()),
                sort_dir: request.filter.as_ref().and_then(|f| f.sort_dir.clone()),
                ..ProjectPaperFilter::default()
            };
            let all = query_hydrated_project_papers(
                conn,
                &request.project_id,
                &sort_only_filter,
            )?;
            all.into_iter()
                .filter(|r| selected_set.contains(r.paper_id.as_str()))
                .collect()
        }
        _ => query_hydrated_project_papers(
            conn,
            &request.project_id,
            &ProjectPaperFilter::default(),
        )?,
    };

    let format = request.format.trim().to_ascii_lowercase();
    let continuation_rows = match format.as_str() {
        "xlsx" | "excel" => {
            let cols = build_export_columns(
                &project.selected_metrics,
                template.as_ref(),
                &rows,
                &request.columns,
            );
            write_xlsx(Path::new(output_path), &cols, &rows)?
        }
        "csv" => {
            let cols = build_export_columns(
                &project.selected_metrics,
                template.as_ref(),
                &rows,
                &request.columns,
            );
            write_csv_bom(Path::new(output_path), &cols, &rows)?;
            0
        }
        "ris" => {
            write_ris(Path::new(output_path), &rows)?;
            0
        }
        "bibtex" | "bib" => {
            write_bibtex(Path::new(output_path), &rows)?;
            0
        }
        other => {
            return Err(AppError::Validation(format!("不支持的导出格式：{other}")));
        }
    };

    Ok(ExportResultDto {
        output_path: output_path.to_string(),
        exported_count: rows.len(),
        continuation_rows,
        format,
    })
}

fn paper_identifier(item: &HydratedProjectPaper) -> String {
    if let Some(pmid) = item.pmid.as_deref().filter(|s| !s.is_empty()) {
        return format!("PMID:{pmid}");
    }
    if let Some(doi) = item.doi.as_deref().filter(|s| !s.is_empty()) {
        return format!("DOI:{doi}");
    }
    item.title.chars().take(60).collect()
}

fn write_xlsx(
    path: &Path,
    columns: &[ExportColumn],
    rows: &[HydratedProjectPaper],
) -> AppResult<usize> {
    let mut workbook = Workbook::new();

    let header_fmt = Format::new()
        .set_bold()
        .set_background_color(Color::RGB(0xEEF2F7));
    let link_fmt = Format::new()
        .set_font_color(Color::RGB(0x1D4ED8))
        .set_underline(FormatUnderline::Single);

    let mut continuations: Vec<(String, String, u32, String)> = Vec::new();
    let mut col_max_chars: Vec<usize> = columns
        .iter()
        .map(|c| c.header().chars().count().max(10))
        .collect();

    {
        let sheet = workbook.add_worksheet();
        sheet
            .set_name("分析结果")
            .map_err(|e| AppError::Io(format!("设置工作表名失败：{e}")))?;
        sheet
            .set_freeze_panes(1, 0)
            .map_err(|e| AppError::Io(format!("冻结首行失败：{e}")))?;

        for (col_idx, col) in columns.iter().enumerate() {
            sheet
                .write_string_with_format(0, col_idx as u16, col.header(), &header_fmt)
                .map_err(|e| AppError::Io(format!("写入表头失败：{e}")))?;
        }

        for (row_offset, item) in rows.iter().enumerate() {
            let excel_row = (row_offset + 1) as u32;
            for (col_idx, col) in columns.iter().enumerate() {
                let c_u16 = col_idx as u16;
                let value = col.value_for(item);

                // Linear O(N) check & split for cells exceeding Excel's 32,767 char limit
                let chunks = split_text_linear(&value, EXCEL_MAX_CELL_CHARS);
                let first_chunk = chunks[0];
                if chunks.len() > 1 {
                    let ident = paper_identifier(item);
                    let field_label = col.header();
                    for (seg_idx, seg) in chunks.iter().enumerate().skip(1) {
                        continuations.push((
                            ident.clone(),
                            field_label.clone(),
                            (seg_idx + 1) as u32,
                            (*seg).to_string(),
                        ));
                    }
                }

                let approx_width = first_chunk.chars().take(60).count();
                if approx_width > col_max_chars[col_idx] {
                    col_max_chars[col_idx] = approx_width;
                }

                if matches!(col, ExportColumn::Title) {
                    if let Some(norm_doi) = crate::dedup::normalize_doi(item.doi.as_deref()) {
                        let url_str = format!("https://doi.org/{norm_doi}");
                        if url_str.len() <= 255
                            && !url_str.chars().any(char::is_whitespace)
                        {
                            let url = Url::new(url_str).set_text(first_chunk);
                            if sheet
                                .write_url_with_format(excel_row, c_u16, &url, &link_fmt)
                                .is_ok()
                            {
                                continue;
                            }
                        }
                    }
                }

                sheet
                    .write_string(excel_row, c_u16, first_chunk)
                    .map_err(|e| AppError::Io(format!("写入单元格失败：{e}")))?;
            }
        }

        for (col_idx, &width) in col_max_chars.iter().enumerate() {
            let clamped = (width as f64 * 1.15).clamp(12.0, 52.0);
            let _ = sheet.set_column_width(col_idx as u16, clamped);
        }
    }

    let continuation_count = continuations.len();
    if !continuations.is_empty() {
        let cont_sheet = workbook.add_worksheet();
        cont_sheet
            .set_name("续表")
            .map_err(|e| AppError::Io(format!("创建续表失败：{e}")))?;
        let _ = cont_sheet.set_freeze_panes(1, 0);

        for (i, h) in ["文献标识", "字段名", "分段序号", "续段内容"].iter().enumerate() {
            cont_sheet
                .write_string_with_format(0, i as u16, *h, &header_fmt)
                .map_err(|e| AppError::Io(format!("写入续表表头失败：{e}")))?;
        }
        for (idx, (ident, field, seg_no, content)) in continuations.into_iter().enumerate() {
            let r = (idx + 1) as u32;
            cont_sheet
                .write_string(r, 0, ident)
                .map_err(|e| AppError::Io(e.to_string()))?;
            cont_sheet
                .write_string(r, 1, field)
                .map_err(|e| AppError::Io(e.to_string()))?;
            cont_sheet
                .write_number(r, 2, seg_no)
                .map_err(|e| AppError::Io(e.to_string()))?;
            cont_sheet
                .write_string(r, 3, content)
                .map_err(|e| AppError::Io(e.to_string()))?;
        }
        let _ = cont_sheet.set_column_width(0, 26.0);
        let _ = cont_sheet.set_column_width(1, 20.0);
        let _ = cont_sheet.set_column_width(2, 10.0);
        let _ = cont_sheet.set_column_width(3, 80.0);
    }

    workbook
        .save(path)
        .map_err(|e| AppError::Io(format!("保存 Excel 文件失败：{e}")))?;

    Ok(continuation_count)
}

fn is_pure_negative_number(raw: &str) -> bool {
    let Some(rest) = raw.strip_prefix('-') else {
        return false;
    };
    let trimmed = rest.trim();
    if trimmed.is_empty() {
        return false;
    }
    let without_pct = trimmed.strip_suffix('%').unwrap_or(trimmed);
    let cleaned = without_pct.replace(',', "");
    cleaned.parse::<f64>().is_ok()
}

fn escape_csv_cell(raw: &str) -> String {
    // L3: Neutralize spreadsheet formula injection without mangling pure negative numbers
    // (e.g. "-0.45", "-12%") or Markdown bullet lists starting with "- ".
    let needs_neutralize = raw.starts_with(['=', '+', '@', '\t', '\r'])
        || (raw.starts_with('-')
            && !raw.starts_with("- ")
            && raw != "-"
            && !is_pure_negative_number(raw));
    let neutralized = if needs_neutralize {
        format!("'{raw}")
    } else {
        raw.to_string()
    };
    if neutralized.contains([',', '"', '\n', '\r']) {
        format!("\"{}\"", neutralized.replace('"', "\"\""))
    } else {
        neutralized
    }
}

fn write_csv_bom(
    path: &Path,
    columns: &[ExportColumn],
    rows: &[HydratedProjectPaper],
) -> AppResult<()> {
    let mut writer = BufWriter::new(File::create(path)?);
    writer.write_all(UTF8_BOM)?;

    let headers: Vec<String> = columns.iter().map(|c| escape_csv_cell(&c.header())).collect();
    writeln!(writer, "{}", headers.join(","))?;

    for item in rows {
        let cells: Vec<String> = columns
            .iter()
            .map(|c| escape_csv_cell(&c.value_for(item)))
            .collect();
        writeln!(writer, "{}", cells.join(","))?;
    }
    writer.flush()?;
    Ok(())
}

fn sanitize_ris_line(raw: &str) -> String {
    raw.replace(['\r', '\n'], " ").trim().to_string()
}

fn write_ris(path: &Path, rows: &[HydratedProjectPaper]) -> AppResult<()> {
    let mut writer = BufWriter::new(File::create(path)?);
    for item in rows {
        writeln!(writer, "TY  - JOUR")?;
        let clean_title = sanitize_ris_line(&item.title);
        if !clean_title.is_empty() {
            writeln!(writer, "TI  - {clean_title}")?;
        }
        for author in &item.authors {
            let trimmed = sanitize_ris_line(author);
            if !trimmed.is_empty() {
                writeln!(writer, "AU  - {trimmed}")?;
            }
        }
        if let Some(jf) = item.journal_full.as_deref().map(sanitize_ris_line).filter(|s| !s.is_empty()) {
            writeln!(writer, "JF  - {jf}")?;
        }
        if let Some(ja) = item.journal_abbr.as_deref().map(sanitize_ris_line).filter(|s| !s.is_empty()) {
            writeln!(writer, "JO  - {ja}")?;
        }
        if let Some(y) = item.publication_year {
            writeln!(writer, "PY  - {y}")?;
        }
        if let Some(doi) = crate::dedup::normalize_doi(item.doi.as_deref())
            .or_else(|| item.doi.as_deref().map(sanitize_ris_line).filter(|s| !s.is_empty()))
        {
            writeln!(writer, "DO  - {doi}")?;
        }
        if let Some(pmid) = item.pmid.as_deref().map(sanitize_ris_line).filter(|s| !s.is_empty()) {
            writeln!(writer, "AN  - {pmid}")?;
        }
        if let Some(abs) = item.abstract_text.as_deref().map(sanitize_ris_line).filter(|s| !s.is_empty()) {
            writeln!(writer, "AB  - {abs}")?;
        }
        for kw in &item.keywords {
            let trimmed = sanitize_ris_line(kw);
            if !trimmed.is_empty() {
                writeln!(writer, "KW  - {trimmed}")?;
            }
        }
        let note = match item.screening_note.as_deref().map(sanitize_ris_line).filter(|s| !s.is_empty()) {
            Some(n) => format!("初筛:{} | {n}", screening_status_cn(&item.screening_status)),
            None => format!("初筛:{}", screening_status_cn(&item.screening_status)),
        };
        writeln!(writer, "N1  - {note}")?;
        writeln!(writer, "ER  - ")?;
        writeln!(writer)?;
    }
    writer.flush()?;
    Ok(())
}

fn escape_bibtex_value(raw: &str) -> String {
    // P2-1: Single-pass char-by-char escape so `\` -> `\textbackslash{}` never has its braces double-escaped
    let mut out = String::with_capacity(raw.len() + 8);
    for ch in raw.chars() {
        match ch {
            '\\' => out.push_str("\\textbackslash{}"),
            '&' => out.push_str("\\&"),
            '%' => out.push_str("\\%"),
            '$' => out.push_str("\\$"),
            '#' => out.push_str("\\#"),
            '_' => out.push_str("\\_"),
            '{' => out.push_str("\\{"),
            '}' => out.push_str("\\}"),
            '\r' | '\n' => out.push(' '),
            other => out.push(other),
        }
    }
    out
}

fn generate_bibtex_key(item: &HydratedProjectPaper, used: &mut HashSet<String>) -> String {
    let author_part = item
        .authors
        .first()
        .map(|a| {
            let surname = a.split(',').next().unwrap_or(a).split_whitespace().last().unwrap_or("anon");
            surname
                .chars()
                .filter(|c| c.is_ascii_alphanumeric())
                .collect::<String>()
                .to_ascii_lowercase()
        })
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "anon".to_string());

    let year_part = item
        .publication_year
        .map(|y| y.to_string())
        .unwrap_or_else(|| "nd".to_string());

    let stop_words = ["the", "a", "an", "of", "in", "on", "for", "and", "with", "to"];
    let title_part = item
        .title
        .split(|c: char| !c.is_ascii_alphanumeric())
        .map(str::to_ascii_lowercase)
        .find(|w| w.len() > 2 && !stop_words.contains(&w.as_str()))
        .unwrap_or_else(|| "paper".to_string());

    let base = format!("{author_part}{year_part}{title_part}");
    if used.insert(base.clone()) {
        return base;
    }

    for suffix_idx in 0..26u8 {
        let ch = (b'a' + suffix_idx) as char;
        let candidate = format!("{base}{ch}");
        if used.insert(candidate.clone()) {
            return candidate;
        }
    }
    let mut num = 2usize;
    loop {
        let candidate = format!("{base}_{num}");
        if used.insert(candidate.clone()) {
            return candidate;
        }
        num += 1;
    }
}

fn write_bibtex(path: &Path, rows: &[HydratedProjectPaper]) -> AppResult<()> {
    let mut writer = BufWriter::new(File::create(path)?);
    let mut used_keys = HashSet::new();

    for item in rows {
        let cite_key = generate_bibtex_key(item, &mut used_keys);
        writeln!(writer, "@article{{{cite_key},")?;

        let mut fields: Vec<(&str, String)> = Vec::new();
        fields.push(("title", escape_bibtex_value(&item.title)));
        if !item.authors.is_empty() {
            let joined = item
                .authors
                .iter()
                .map(|a| escape_bibtex_value(a))
                .collect::<Vec<_>>()
                .join(" and ");
            fields.push(("author", joined));
        }
        if let Some(j) = item
            .journal_full
            .as_deref()
            .or(item.journal_abbr.as_deref())
            .filter(|s| !s.trim().is_empty())
        {
            fields.push(("journal", escape_bibtex_value(j)));
        }
        if let Some(y) = item.publication_year {
            fields.push(("year", y.to_string()));
        }
        if let Some(doi) = crate::dedup::normalize_doi(item.doi.as_deref())
            .or_else(|| item.doi.as_deref().map(sanitize_ris_line).filter(|s| !s.is_empty()))
        {
            // P2-1: Do NOT LaTeX-escape DOI (underscores in DOIs must stay raw for Zotero/BibTeX)
            fields.push(("doi", doi));
        }
        if let Some(pmid) = item.pmid.as_deref().filter(|s| !s.trim().is_empty()) {
            fields.push(("pmid", pmid.trim().to_string()));
        }
        if let Some(abs) = item
            .abstract_text
            .as_deref()
            .filter(|s| !s.trim().is_empty())
        {
            fields.push(("abstract", escape_bibtex_value(abs)));
        }
        if !item.keywords.is_empty() {
            fields.push((
                "keywords",
                escape_bibtex_value(&item.keywords.join("; ")),
            ));
        }
        let note = match item.screening_note.as_deref().filter(|s| !s.trim().is_empty()) {
            Some(n) => format!("Screening: {} - {}", item.screening_status, n),
            None => format!("Screening: {}", item.screening_status),
        };
        fields.push(("note", escape_bibtex_value(&note)));

        for (idx, (k, v)) in fields.iter().enumerate() {
            let comma = if idx + 1 < fields.len() { "," } else { "" };
            writeln!(writer, "  {k} = {{{v}}}{comma}")?;
        }
        writeln!(writer, "}}")?;
        writeln!(writer)?;
    }

    writer.flush()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{migrations, new_id, now_ms, seeds};
    use crate::dedup::ingest_papers_batch;
    use crate::easyscholar::{parse_easyscholar_response, save_cached_journal_metrics};
    use crate::models::{CreateProjectInput, PaperCandidate};
    use crate::review::{save_paper_analysis_edits, update_paper_screening};
    use calamine::{open_workbook_auto, Reader};
    use rusqlite::params;
    use serde_json::json;
    use std::io::Read;
    use tempfile::tempdir;

    fn setup_project_with_rich_paper() -> (Connection, String, String) {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        migrations::run_migrations(&mut conn).unwrap();
        seeds::seed_builtin_templates(&mut conn).unwrap();

        let proj = projects::create_project(
            &mut conn,
            CreateProjectInput {
                name: "Export Project".into(),
                description: "".into(),
                source_mode: Some("local_import".into()),
                template_id: None,
                download_limit: Some(20),
                selected_metrics: vec!["sciif".into(), "xdu".into()],
                ..Default::default()
            },
        )
        .unwrap();

        let huge_abstract = "科研超长摘要段。".repeat(13_000); // > 100,000 chars!
        let p1 = PaperCandidate {
            pmid: Some("998877".into()),
            doi: Some("10.1038/s41591-025-9999".into()),
            title: "Precision Oncology & AI_Model (100% Gain)".into(),
            authors: vec!["Zhang, Wei".into(), "Smith, Anna".into()],
            journal_full: Some("Nature Medicine".into()),
            journal_abbr: Some("Nat Med".into()),
            publication_year: Some(2025),
            keywords: vec!["Oncology".into(), "AI".into()],
            abstract_text: Some(huge_abstract),
            extra_fields: Default::default(),
            raw_record: None,
            source_type: "wos".into(),
            source_file: None,
        };
        let p2 = PaperCandidate {
            pmid: Some("998878".into()),
            doi: Some("10.1038/s41591-025-8888".into()),
            title: "Precision Oncology Second Study".into(),
            authors: vec!["Zhang, Wei".into()],
            journal_full: Some("Nature Medicine".into()),
            journal_abbr: Some("Nat Med".into()),
            publication_year: Some(2025),
            keywords: vec![],
            abstract_text: Some("Short abstract with \"quotes\", comma\nand newline.".into()),
            extra_fields: Default::default(),
            raw_record: None,
            source_type: "pubmed".into(),
            source_file: None,
        };
        ingest_papers_batch(&mut conn, &proj.id, vec![p1, p2]).unwrap();

        let m = parse_easyscholar_response(
            "Nature Medicine",
            &json!({"code":200,"data":{"officialRank":{"all":{"sciif":"58.7","xdu":"西电Top"}}}}),
        )
        .unwrap();
        save_cached_journal_metrics(&conn, &m).unwrap();

        let papers = projects::list_project_papers(&conn, &proj.id, Default::default()).unwrap();
        let pid1 = papers
            .iter()
            .find(|p| p.pmid.as_deref() == Some("998877"))
            .unwrap()
            .paper_id
            .clone();

        // Mark p1 included + add AI analysis + manual edit overriding AI value
        update_paper_screening(
            &mut conn,
            &proj.id,
            std::slice::from_ref(&pid1),
            "include",
            Some("重点纳入".into()),
        )
        .unwrap();
        let aid = new_id();
        let now = now_ms();
        conn.execute(
            "INSERT INTO analysis_results (id, paper_id, project_id, template_id, template_version, model_id, status, attempts, raw_response, structured_json, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, 'm1', 'succeeded', 1, 'raw-ai', '{\"core_conclusion\":\"AI Original Conclusion\"}', ?6, ?6)",
            params![
                aid,
                pid1,
                proj.id,
                proj.template_id.as_deref().unwrap(),
                proj.template_version.unwrap(),
                now
            ],
        )
        .unwrap();
        conn.execute(
            "UPDATE project_papers SET active_analysis_id = ?2 WHERE project_id = ?1 AND paper_id = ?3",
            params![proj.id, aid, pid1],
        )
        .unwrap();
        save_paper_analysis_edits(
            &mut conn,
            &proj.id,
            &pid1,
            Some(json!({"core_conclusion": "Human Edited Conclusion"})),
            None,
            None,
        )
        .unwrap();

        (conn, proj.id, pid1)
    }

    #[test]
    fn exports_xlsx_with_doi_hyperlink_edited_override_and_linear_continuation_sheet() {
        let (conn, proj_id, _) = setup_project_with_rich_paper();
        let dir = tempdir().unwrap();
        let xlsx_path = dir.path().join("report.xlsx");

        let start = std::time::Instant::now();
        let res = export_project_papers(
            &conn,
            &ExportProjectPapersRequest {
                project_id: proj_id,
                format: "xlsx".into(),
                scope: "all".into(),
                filter: None,
                selected_paper_ids: vec![],
                columns: vec![],
                output_path: xlsx_path.to_string_lossy().to_string(),
            },
        )
        .unwrap();
        assert!(start.elapsed().as_millis() < 2000, "linear split must be fast");
        assert_eq!(res.exported_count, 2);
        assert!(res.continuation_rows >= 3, "100k+ char abstract must split into continuation rows");

        // Verify workbook readable by calamine and contains both sheets & edited override
        let mut wb = open_workbook_auto(&xlsx_path).unwrap();
        let sheets = wb.sheet_names();
        assert!(sheets.contains(&"分析结果".to_string()));
        assert!(sheets.contains(&"续表".to_string()));

        let main_range = wb.worksheet_range("分析结果").unwrap();
        let all_text: String = main_range
            .rows()
            .flat_map(|r| r.iter().map(|c| c.to_string()))
            .collect::<Vec<_>>()
            .join(" | ");
        assert!(all_text.contains("Human Edited Conclusion"));
        assert!(!all_text.contains("AI Original Conclusion"));
        assert!(all_text.contains("西安电子科技大学"));
        assert!(all_text.contains("西电Top"));

        // Inspect XLSX XML inside zip to assert actual DOI hyperlink target!
        let mut zip = zip::ZipArchive::new(File::open(&xlsx_path).unwrap()).unwrap();
        let mut rels_xml = String::new();
        zip.by_name("xl/worksheets/_rels/sheet1.xml.rels")
            .unwrap()
            .read_to_string(&mut rels_xml)
            .unwrap();
        assert!(rels_xml.contains("https://doi.org/10.1038/s41591-025-9999"));
    }

    #[test]
    fn exports_csv_with_utf8_bom_and_filtered_ris_bibtex_with_key_dedup() {
        let (conn, proj_id, _) = setup_project_with_rich_paper();
        let dir = tempdir().unwrap();

        // 1. CSV with UTF-8 BOM
        let csv_path = dir.path().join("out.csv");
        export_project_papers(
            &conn,
            &ExportProjectPapersRequest {
                project_id: proj_id.clone(),
                format: "csv".into(),
                scope: "all".into(),
                filter: None,
                selected_paper_ids: vec![],
                columns: vec![],
                output_path: csv_path.to_string_lossy().to_string(),
            },
        )
        .unwrap();
        let bytes = std::fs::read(&csv_path).unwrap();
        assert_eq!(&bytes[..3], UTF8_BOM);
        let csv_str = std::str::from_utf8(&bytes[3..]).unwrap();
        assert!(csv_str.contains("Human Edited Conclusion"));
        assert!(csv_str.contains("\"\"quotes\"\""));

        // 2. RIS filtered to "include" ONLY (1 paper)
        let ris_path = dir.path().join("included.ris");
        let ris_res = export_project_papers(
            &conn,
            &ExportProjectPapersRequest {
                project_id: proj_id.clone(),
                format: "ris".into(),
                scope: "filtered".into(),
                filter: Some(ProjectPaperFilter {
                    screening_statuses: vec!["include".into()],
                    ..Default::default()
                }),
                selected_paper_ids: vec![],
                columns: vec![],
                output_path: ris_path.to_string_lossy().to_string(),
            },
        )
        .unwrap();
        assert_eq!(ris_res.exported_count, 1);
        let ris_text = std::fs::read_to_string(&ris_path).unwrap();
        assert!(ris_text.contains("DO  - 10.1038/s41591-025-9999"));
        assert!(ris_text.contains("N1  - 初筛:纳入 | 重点纳入"));

        // 3. BibTeX all papers -> verify key dedup (zhang2025precision vs zhang2025precisiona) & LaTeX escapes
        let bib_path = dir.path().join("all.bib");
        export_project_papers(
            &conn,
            &ExportProjectPapersRequest {
                project_id: proj_id,
                format: "bibtex".into(),
                scope: "all".into(),
                filter: None,
                selected_paper_ids: vec![],
                columns: vec![],
                output_path: bib_path.to_string_lossy().to_string(),
            },
        )
        .unwrap();
        let bib_text = std::fs::read_to_string(&bib_path).unwrap();
        assert!(bib_text.contains("@article{zhang2025precision,"));
        assert!(bib_text.contains("@article{zhang2025precisiona,"));
        assert!(bib_text.contains("\\&"));
        assert!(bib_text.contains("\\_"));
        assert!(bib_text.contains("\\%"));
    }

    #[test]
    fn csv_neutralizes_formula_injection_and_bibtex_escapes_backslash_without_escaping_doi() {
        assert_eq!(escape_csv_cell("=CMD|' /C calc'!A0"), "'=CMD|' /C calc'!A0");
        assert_eq!(escape_csv_cell("+SUM(A1:A2)"), "'+SUM(A1:A2)");
        assert_eq!(escape_csv_cell("@evil"), "'@evil");
        assert_eq!(escape_csv_cell("normal text"), "normal text");

        assert_eq!(
            escape_bibtex_value(r"a\b & c_d {e}"),
            r"a\textbackslash{}b \& c\_d \{e\}"
        );
    }

    #[test]
    fn exports_metrics_and_translations_even_when_project_selected_metrics_is_empty_with_abbr_fallback() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        migrations::run_migrations(&mut conn).unwrap();
        seeds::seed_builtin_templates(&mut conn).unwrap();

        // New project without explicit selected_metrics gets recommended 6 metrics by default
        let created = projects::create_project(
            &mut conn,
            CreateProjectInput {
                name: "Default Metrics Check".into(),
                source_mode: Some("local_import".into()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(created.selected_metrics.len(), 6);
        assert!(created.selected_metrics.contains(&"sciUp".to_string()));
        assert!(created.selected_metrics.contains(&"sciif".to_string()));

        // Explicitly clear selected_metrics to simulate a legacy project with selected_metrics_json = '[]'
        let proj = projects::update_project(
            &mut conn,
            &created.id,
            crate::models::UpdateProjectInput {
                selected_metrics: Some(vec![]),
                ..Default::default()
            },
        )
        .unwrap();
        assert!(proj.selected_metrics.is_empty());

        ingest_papers_batch(
            &mut conn,
            &proj.id,
            vec![PaperCandidate {
                pmid: Some("776655".into()),
                doi: Some("10.1038/s41591-025-7777".into()),
                title: "Abbr Fallback Metric Paper".into(),
                authors: vec!["Wang, Qiang".into()],
                journal_full: Some("Nature Medicine".into()),
                journal_abbr: Some("Nat Med".into()),
                publication_year: Some(2025),
                keywords: vec![],
                abstract_text: Some("Original abstract body.".into()),
                extra_fields: Default::default(),
                raw_record: None,
                source_type: "pubmed".into(),
                source_file: None,
            }],
        )
        .unwrap();

        // Populate journal_metrics_cache ONLY under `journal_abbr` ("Nat Med"), NOT `journal_full`!
        let cached = parse_easyscholar_response(
            "Nat Med",
            &json!({"code":200,"data":{"officialRank":{"all":{"sciif":"58.7","sciUp":"1区","xdu":"西电Top"}}}}),
        )
        .unwrap();
        save_cached_journal_metrics(&conn, &cached).unwrap();

        let pid1 = projects::list_project_papers(&conn, &proj.id, Default::default()).unwrap()[0]
            .paper_id
            .clone();
        let aid = new_id();
        let now = now_ms();
        conn.execute(
            "INSERT INTO analysis_results (id, paper_id, project_id, template_id, template_version, model_id, status, attempts, structured_json, title_zh, abstract_zh, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, 'm1', 'succeeded', 1, '{\"core_conclusion\":\"AI结论\"}', 'AI标题译文', 'AI摘要译文', ?6, ?6)",
            params![
                aid,
                pid1,
                proj.id,
                proj.template_id.as_deref().unwrap(),
                proj.template_version.unwrap(),
                now
            ],
        )
        .unwrap();
        conn.execute(
            "UPDATE project_papers SET active_analysis_id = ?2 WHERE project_id = ?1 AND paper_id = ?3",
            params![proj.id, aid, pid1],
        )
        .unwrap();
        // Manually override title translation while keeping AI abstract translation
        save_paper_analysis_edits(
            &mut conn,
            &proj.id,
            &pid1,
            None,
            Some("人工精修标题译文".into()),
            None,
        )
        .unwrap();

        let dir = tempdir().unwrap();
        let requested_cols = vec![
            "title".into(),
            "meta:title_zh".into(),
            "meta:abstract_zh".into(),
            "metric:sciUp".into(),
            "metric:sciif".into(),
            "metric:xdu".into(),
        ];

        // 1. Excel export
        let xlsx_path = dir.path().join("metrics_empty_proj.xlsx");
        export_project_papers(
            &conn,
            &ExportProjectPapersRequest {
                project_id: proj.id.clone(),
                format: "xlsx".into(),
                scope: "all".into(),
                filter: None,
                selected_paper_ids: vec![],
                columns: requested_cols.clone(),
                output_path: xlsx_path.to_string_lossy().to_string(),
            },
        )
        .unwrap();

        let mut wb = open_workbook_auto(&xlsx_path).unwrap();
        let range = wb.worksheet_range("分析结果").unwrap();
        let xlsx_text: String = range
            .rows()
            .flat_map(|r| r.iter().map(|c| c.to_string()))
            .collect::<Vec<_>>()
            .join(" | ");
        assert!(xlsx_text.contains("标题翻译"));
        assert!(xlsx_text.contains("摘要翻译"));
        assert!(xlsx_text.contains("人工精修标题译文"));
        assert!(xlsx_text.contains("AI摘要译文"));
        assert!(xlsx_text.contains("中科院升级版大类"));
        assert!(xlsx_text.contains("1区"));
        assert!(xlsx_text.contains("SCI 影响因子 (IF)"));
        assert!(xlsx_text.contains("58.7"));
        assert!(xlsx_text.contains("西安电子科技大学"));
        assert!(xlsx_text.contains("西电Top"));

        // 2. CSV export
        let csv_path = dir.path().join("metrics_empty_proj.csv");
        export_project_papers(
            &conn,
            &ExportProjectPapersRequest {
                project_id: proj.id,
                format: "csv".into(),
                scope: "all".into(),
                filter: None,
                selected_paper_ids: vec![],
                columns: requested_cols,
                output_path: csv_path.to_string_lossy().to_string(),
            },
        )
        .unwrap();
        let csv_bytes = std::fs::read(&csv_path).unwrap();
        let csv_text = std::str::from_utf8(&csv_bytes[3..]).unwrap();
        assert!(csv_text.contains("标题翻译"));
        assert!(csv_text.contains("摘要翻译"));
        assert!(csv_text.contains("人工精修标题译文"));
        assert!(csv_text.contains("AI摘要译文"));
        assert!(csv_text.contains("中科院升级版大类"));
        assert!(csv_text.contains("1区"));
        assert!(csv_text.contains("58.7"));
        assert!(csv_text.contains("西电Top"));
    }

    #[test]
    fn l3_csv_escape_preserves_negative_numbers_and_markdown_bullets_while_neutralizing_formulas() {
        assert_eq!(escape_csv_cell("-0.45"), "-0.45");
        assert_eq!(escape_csv_cell("-12.5%"), "-12.5%");
        assert_eq!(escape_csv_cell("- Item one"), "- Item one");
        assert_eq!(escape_csv_cell("=CMD|' /C calc'!A0"), "'=CMD|' /C calc'!A0");
        assert_eq!(escape_csv_cell("+1+1"), "'+1+1");
        assert_eq!(escape_csv_cell("@SUM(A1:A2)"), "'@SUM(A1:A2)");
        assert_eq!(escape_csv_cell("-SUM(A1:A2)"), "'-SUM(A1:A2)");
    }

    #[test]
    fn l5_selected_export_respects_sort_order_and_m6_exports_deleted_template_labels() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        migrations::run_migrations(&mut conn).unwrap();
        seeds::seed_builtin_templates(&mut conn).unwrap();

        let tpl = crate::templates::save_template(
            &mut conn,
            crate::models::SaveTemplateInput {
                id: None,
                slug: Some("export-deleted-tpl".into()),
                name: "导出软删模板".into(),
                description: "".into(),
                output_language: "zh-CN".into(),
                fields: vec![crate::models::TemplateField {
                    key: "endpoint".into(),
                    label: "主要终点指标".into(),
                    description: "".into(),
                    data_type: "text".into(),
                    required: true,
                }],
                custom_instructions: None,
            },
        )
        .unwrap();

        let proj = projects::create_project(
            &mut conn,
            CreateProjectInput {
                name: "Sorted Selected Export".into(),
                source_mode: Some("local_import".into()),
                template_id: Some(tpl.id.clone()),
                ..Default::default()
            },
        )
        .unwrap();

        ingest_papers_batch(
            &mut conn,
            &proj.id,
            vec![
                PaperCandidate {
                    pmid: Some("111".into()),
                    doi: None,
                    title: "Zeta 2020 Paper".into(),
                    authors: vec![],
                    journal_full: None,
                    journal_abbr: None,
                    publication_year: Some(2020),
                    keywords: vec![],
                    abstract_text: None,
                    extra_fields: Default::default(),
                    raw_record: None,
                    source_type: "wos".into(),
                    source_file: None,
                },
                PaperCandidate {
                    pmid: Some("222".into()),
                    doi: None,
                    title: "Alpha 2025 Paper".into(),
                    authors: vec![],
                    journal_full: None,
                    journal_abbr: None,
                    publication_year: Some(2025),
                    keywords: vec![],
                    abstract_text: None,
                    extra_fields: Default::default(),
                    raw_record: None,
                    source_type: "wos".into(),
                    source_file: None,
                },
            ],
        )
        .unwrap();

        // Soft-delete template before export (M6)
        crate::templates::delete_template(&mut conn, &tpl.id).unwrap();

        let papers = projects::list_project_papers(&conn, &proj.id, Default::default()).unwrap();
        let selected_ids: Vec<String> = papers.iter().map(|p| p.paper_id.clone()).collect();

        let dir = tempdir().unwrap();
        let csv_path = dir.path().join("selected_sorted.csv");
        export_project_papers(
            &conn,
            &ExportProjectPapersRequest {
                project_id: proj.id.clone(),
                format: "csv".into(),
                scope: "selected".into(),
                filter: Some(ProjectPaperFilter {
                    sort_by: Some("year".into()),
                    sort_dir: Some("asc".into()),
                    ..Default::default()
                }),
                selected_paper_ids: selected_ids,
                columns: vec!["title".into(), "publication_year".into(), "ai:endpoint".into()],
                output_path: csv_path.to_string_lossy().to_string(),
            },
        )
        .unwrap();

        let bytes = std::fs::read(&csv_path).unwrap();
        let text = std::str::from_utf8(&bytes[3..]).unwrap();
        let lines: Vec<&str> = text.lines().collect();
        assert_eq!(lines.len(), 3);
        assert!(lines[0].contains("主要终点指标"));
        assert!(lines[1].contains("Zeta 2020 Paper"));
        assert!(lines[2].contains("Alpha 2025 Paper"));
    }
}
