//! TXT / Markdown 切分：标题边界与连续空行，所有偏移按 Unicode 标量口径。
//!
//! 设计取舍：
//! - 标题切分只在「文档最小标题级别」切，h3 以下留在章内，避免一本书被拆成上千小节；
//! - TXT 先识别章节标题（至少 2 处，或首行即标题），否则按 2 行以上空行分段；
//! - 没有任何空行的长文按行累积到目标长度，避免单节超过章节正文上限；
//! - section_key 只由标题生成（同名按出现顺序加后缀），不绑定内容哈希：
//!   源章节正文变长/变短后旧溯源仍能匹配，双方都变才进入冲突。

use std::collections::HashSet;
use std::sync::LazyLock;

use regex::Regex;

use crate::commands::project_workspace::content_sha256;
use crate::error::{AppError, AppResult};

const MIN_SECTION_CHARS: usize = 300;
const TARGET_SECTION_CHARS: usize = 5_000;

static MD_HEADING: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$").unwrap());
pub(super) static TXT_HEADING: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)^\s*(第[0-9零〇一二三四五六七八九十百千万两]+[章回节卷部篇]|楔子|序章|序幕|引子|尾声|后记|番外|chapter\s+[0-9]+)",
    )
    .unwrap()
});

/// 卷/部/篇是容器级标题，不应当作“正文叙事章节”的证据。
pub(super) fn is_volume_heading_title(title: &str) -> bool {
    let trimmed = title.trim();
    if !trimmed.starts_with('第') {
        return false;
    }
    trimmed
        .chars()
        .skip(1)
        .find(|c| matches!(c, '章' | '回' | '节' | '卷' | '部' | '篇'))
        .is_some_and(|c| matches!(c, '卷' | '部' | '篇'))
}

#[derive(Debug, Clone)]
struct Line {
    line_no: i64,
    start: usize,
    content_end: usize,
    end: usize,
    text: String,
}

#[derive(Debug, Clone)]
struct RawSection {
    title: String,
    level: i64,
    start: usize,
    end: usize,
    start_line: i64,
    end_line: i64,
    split_method: &'static str,
    confidence: f64,
}

#[derive(Debug, Clone)]
pub struct SectionDraft {
    pub key: String,
    pub title: String,
    pub level: i64,
    pub ordinal: i64,
    pub start_scalar: usize,
    pub end_scalar: usize,
    pub start_line: i64,
    pub end_line: i64,
    pub content_hash: String,
    pub split_method: &'static str,
    pub confidence: f64,
    pub char_count: usize,
    pub excerpt: String,
    pub content: String,
}

#[derive(Debug, Clone)]
pub struct ParsedSource {
    pub sections: Vec<SectionDraft>,
    pub split_method: String,
    pub line_count: i64,
}

pub fn parse_source(text: &str) -> AppResult<ParsedSource> {
    let lines = split_lines(text);
    let raw = split_markdown(&lines, text)
        .or_else(|| split_txt_heading(&lines, text))
        .unwrap_or_else(|| split_txt_blocks(&lines, text));

    if raw.len() > super::MAX_SOURCE_SECTIONS {
        return Err(AppError::Validation(format!(
            "source_section_limit: 分节 {} 超过上限 {}，请拆分文件后再导入",
            raw.len(),
            super::MAX_SOURCE_SECTIONS
        )));
    }

    let ranges: Vec<(usize, usize)> = raw.iter().map(|s| (s.start, s.end)).collect();
    let contents = extract_sections(text, &ranges);
    let mut used_keys = HashSet::new();
    let mut sections = Vec::with_capacity(raw.len());
    for (ordinal, (meta, content)) in raw.into_iter().zip(contents).enumerate() {
        let hash = content_sha256(&content);
        let base_key = short_hash(meta.title.trim());
        let mut key = base_key.clone();
        let mut suffix = 1;
        while !used_keys.insert(key.clone()) {
            suffix += 1;
            key = format!("{base_key}-{suffix}");
        }
        let excerpt: String = content.chars().take(80).collect();
        sections.push(SectionDraft {
            key,
            title: meta.title,
            level: meta.level,
            ordinal: ordinal as i64,
            start_scalar: meta.start,
            end_scalar: meta.end,
            start_line: meta.start_line,
            end_line: meta.end_line,
            content_hash: hash,
            split_method: meta.split_method,
            confidence: meta.confidence,
            char_count: content.chars().count(),
            excerpt,
            content,
        });
    }

    let split_method = sections
        .first()
        .map(|s| s.split_method.to_string())
        .unwrap_or_else(|| "empty".to_string());
    Ok(ParsedSource {
        sections,
        split_method,
        line_count: lines.len() as i64,
    })
}

fn split_lines(text: &str) -> Vec<Line> {
    let mut lines = Vec::new();
    let mut scalar = 0usize;
    let mut line_no = 1i64;
    for raw in text.split_inclusive('\n') {
        let mut body = raw;
        if body.ends_with('\n') {
            body = &body[..body.len() - 1];
        }
        if body.ends_with('\r') {
            body = &body[..body.len() - 1];
        }
        let chars = raw.chars().count();
        let content_chars = body.chars().count();
        lines.push(Line {
            line_no,
            start: scalar,
            content_end: scalar + content_chars,
            end: scalar + chars,
            text: body.to_string(),
        });
        scalar += chars;
        line_no += 1;
    }
    if lines.is_empty() {
        lines.push(Line {
            line_no: 1,
            start: 0,
            content_end: 0,
            end: 0,
            text: String::new(),
        });
    }
    lines
}

fn split_markdown(lines: &[Line], text: &str) -> Option<Vec<RawSection>> {
    let mut headings: Vec<(usize, i64, String)> = Vec::new();
    for (idx, line) in lines.iter().enumerate() {
        if let Some(caps) = MD_HEADING.captures(&line.text) {
            let level = caps.get(1).map(|m| m.as_str().len()).unwrap_or(1) as i64;
            let title = caps
                .get(2)
                .map(|m| m.as_str().trim().to_string())
                .unwrap_or_default();
            headings.push((
                idx,
                level,
                if title.is_empty() {
                    "未命名".into()
                } else {
                    title
                },
            ));
        }
    }
    if headings.is_empty() {
        return None;
    }
    let split_level = markdown_split_level(&headings);
    let min_level = headings
        .iter()
        .map(|(_, level, _)| *level)
        .min()
        .unwrap_or(1);
    // 常见结构是 # 书名 / ## 第一卷 / ### 第一章，同时用 ## 放人物设定、故事大纲。
    // 正文按章节层切，较浅层的资料标题也保留为独立分节，避免设定被并进上一章。
    let boundaries: Vec<&(usize, i64, String)> = headings
        .iter()
        .filter(|(_, level, title)| {
            *level == split_level
                || (*level < split_level && *level > min_level && is_material_heading(title.trim()))
        })
        .collect();
    let mut sections = build_heading_sections(lines, text, &boundaries, "markdown_heading", 0.92);
    drop_ignorable_markdown_preface(&mut sections, text);
    Some(sections)
}

/// 顶部只有一个标题时，常见为文档名（# 书名）或单卷容器（# 第一卷）；
/// 这类标题不应把整本书压成一个分节，应下钻到真正的章节/资料小节层级。
fn markdown_split_level(headings: &[(usize, i64, String)]) -> i64 {
    let min_level = headings
        .iter()
        .map(|(_, level, _)| *level)
        .min()
        .unwrap_or(1);
    let top: Vec<&(usize, i64, String)> = headings
        .iter()
        .filter(|(_, level, _)| *level == min_level)
        .collect();
    if top.len() != 1 {
        return min_level;
    }
    let title = top[0].2.trim();
    let is_chapter = TXT_HEADING.is_match(title);
    if is_chapter && !is_volume_heading_title(title) {
        return min_level;
    }
    let mut deeper: Vec<i64> = headings
        .iter()
        .map(|(_, level, _)| *level)
        .filter(|level| *level > min_level)
        .collect();
    deeper.sort_unstable();
    deeper.dedup();
    let Some(first_level) = deeper.first().copied() else {
        return min_level;
    };
    let at_first: Vec<&(usize, i64, String)> = headings
        .iter()
        .filter(|(_, level, _)| *level == first_level)
        .collect();
    let all_volumes = at_first
        .iter()
        .all(|(_, _, title)| is_volume_heading_title(title));
    if all_volumes {
        return deeper
            .iter()
            .skip(1)
            .copied()
            .find(|level| {
                headings
                    .iter()
                    .filter(|(_, l, title)| {
                        l == level
                            && TXT_HEADING.is_match(title.trim())
                            && !is_volume_heading_title(title)
                    })
                    .count()
                    >= 2
            })
            .unwrap_or(first_level);
    }
    let single_chapter = at_first.len() == 1 && TXT_HEADING.is_match(at_first[0].2.trim());
    let has_chapter_at_first = at_first
        .iter()
        .any(|(_, _, title)| TXT_HEADING.is_match(title.trim()) && !is_volume_heading_title(title));
    let has_material_at_first = at_first
        .iter()
        .any(|(_, _, title)| is_material_heading(title.trim()));
    // 卷/资料标题与章节混在同一层时，若更深层已有真正的章节标题，优先切章节。
    let mixed_container = has_material_at_first && !has_chapter_at_first;
    if single_chapter || (at_first.len() >= 2 && !mixed_container) || deeper.len() == 1 {
        return first_level;
    }
    deeper
        .iter()
        .copied()
        .find(|level| {
            let chapter_count = headings
                .iter()
                .filter(|(_, l, title)| {
                    l == level
                        && TXT_HEADING.is_match(title.trim())
                        && !is_volume_heading_title(title)
                })
                .count();
            chapter_count >= 2
        })
        .unwrap_or(first_level)
}

/// 被跳过的书名/卷容器标题若单独构成前言，不再生成一个空的「前言」分节。
fn drop_ignorable_markdown_preface(sections: &mut Vec<RawSection>, text: &str) {
    let Some(first) = sections.first() else {
        return;
    };
    if first.title != "前言" {
        return;
    }
    let prefix: String = text
        .chars()
        .skip(first.start)
        .take(first.end.saturating_sub(first.start))
        .collect();
    let ignorable = prefix
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .all(|line| {
            heading_title_for_path(line)
                .is_some_and(|title| !TXT_HEADING.is_match(title) || is_volume_heading_title(title))
        });
    if ignorable {
        sections.remove(0);
    }
}

fn heading_title_for_path(line: &str) -> Option<&str> {
    MD_HEADING
        .captures(line)
        .and_then(|caps| caps.get(2))
        .map(|m| m.as_str().trim())
}

mod txt;

use self::txt::{is_material_heading, split_txt_blocks, split_txt_heading};

fn build_heading_sections(
    lines: &[Line],
    text: &str,
    boundaries: &[&(usize, i64, String)],
    method: &'static str,
    confidence: f64,
) -> Vec<RawSection> {
    let mut sections = Vec::new();
    let total = text.chars().count();
    if let Some((first_idx, _, _)) = boundaries.first() {
        let start = lines[*first_idx].start;
        if text
            .chars()
            .take(start)
            .collect::<String>()
            .trim()
            .is_empty()
        {
            // 前言为空，不生成空节。
        } else {
            sections.push(RawSection {
                title: "前言".into(),
                level: 0,
                start: 0,
                end: start,
                start_line: 1,
                end_line: lines[*first_idx].line_no.saturating_sub(1).max(1),
                split_method: method,
                confidence: confidence * 0.9,
            });
        }
    }
    for (pos, (line_idx, level, title)) in boundaries.iter().enumerate() {
        let start = lines[*line_idx].start;
        let end = boundaries
            .get(pos + 1)
            .map(|(next_idx, _, _)| lines[*next_idx].start)
            .unwrap_or(total);
        let end_line = if pos + 1 < boundaries.len() {
            lines[boundaries[pos + 1].0].line_no.saturating_sub(1)
        } else {
            lines.len() as i64
        };
        sections.push(RawSection {
            title: title.clone(),
            level: *level,
            start,
            end,
            start_line: lines[*line_idx].line_no,
            end_line: end_line.max(lines[*line_idx].line_no),
            split_method: method,
            confidence,
        });
    }
    sections
}

/// 一次扫描按标量下标切出所有片段，避免 O(节数 × 全文长度)。
fn extract_sections(text: &str, ranges: &[(usize, usize)]) -> Vec<String> {
    if ranges.is_empty() {
        return Vec::new();
    }
    let mut boundary_bytes = std::collections::HashMap::new();
    let wanted: HashSet<usize> = ranges.iter().flat_map(|(s, e)| [*s, *e]).collect();
    let mut scalar = 0usize;
    for (byte, _) in text.char_indices() {
        if wanted.contains(&scalar) {
            boundary_bytes.insert(scalar, byte);
        }
        scalar += 1;
    }
    if wanted.contains(&scalar) {
        boundary_bytes.insert(scalar, text.len());
    }
    ranges
        .iter()
        .map(|(start, end)| {
            let s = boundary_bytes.get(start).copied().unwrap_or(0);
            let e = boundary_bytes.get(end).copied().unwrap_or(text.len());
            text.get(s..e).unwrap_or_default().to_string()
        })
        .collect()
}

fn short_hash(input: &str) -> String {
    let full = content_sha256(input);
    full.chars().take(16).collect()
}

#[cfg(test)]
mod tests;
