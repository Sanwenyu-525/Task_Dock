use super::{
    build_heading_sections, Line, RawSection, MIN_SECTION_CHARS, TARGET_SECTION_CHARS, TXT_HEADING,
};

const MATERIAL_SUFFIXES: &[&str] = &[
    "设定",
    "设定集",
    "世界观",
    "人物关系",
    "人物档案",
    "角色档案",
    "人物表",
    "角色表",
    "组织架构",
    "时间线",
    "伏笔表",
    "大纲",
    "细纲",
    "粗纲",
    "梗概",
    "小传",
    "修炼体系",
    "力量体系",
    "等级体系",
    "魔法体系",
];

/// 混合 TXT 里常见的「人物设定」「故事大纲」「=== 故事大纲 ===」等独立小节标题。
/// 只认整行短标题，带句读/引号的正文句子不会成为切分边界。
pub(super) fn is_material_heading(line: &str) -> bool {
    let core = line
        .trim()
        .trim_matches(|c: char| {
            matches!(
                c,
                '【' | '】'
                    | '['
                    | ']'
                    | '「'
                    | '」'
                    | '『'
                    | '』'
                    | '='
                    | '*'
                    | '—'
                    | '-'
                    | '#'
                    | '~'
                    | '（'
                    | '）'
                    | '('
                    | ')'
                    | ' '
                    | '\t'
            )
        })
        .trim()
        .trim_end_matches(['：', ':'])
        .trim();
    if core.is_empty() || core.chars().count() > 24 {
        return false;
    }
    if core.chars().any(|c| {
        matches!(
            c,
            '。' | '！'
                | '？'
                | '，'
                | '；'
                | '：'
                | ':'
                | ','
                | '!'
                | '?'
                | ';'
                | '“'
                | '”'
                | '"'
                | '「'
                | '」'
                | '『'
                | '』'
        )
    }) {
        return false;
    }
    if MATERIAL_SUFFIXES
        .iter()
        .any(|suffix| core == *suffix || core.ends_with(*suffix))
    {
        return true;
    }
    let plan_prefix = [
        "剧情", "故事", "写作", "创作", "章节", "分卷", "主线", "支线", "人物", "大纲", "细纲",
        "卷",
    ];
    core == "规划"
        || (core.ends_with("规划") && plan_prefix.iter().any(|word| core.contains(*word)))
}

pub(super) fn split_txt_heading(lines: &[Line], text: &str) -> Option<Vec<RawSection>> {
    let mut headings: Vec<(usize, i64, String)> = Vec::new();
    for (idx, line) in lines.iter().enumerate() {
        let trimmed = line.text.trim();
        if trimmed.is_empty() {
            continue;
        }
        let heading = TXT_HEADING.is_match(trimmed) || is_material_heading(trimmed);
        if heading && trimmed.chars().count() <= 80 {
            headings.push((idx, 1, trimmed.chars().take(80).collect()));
        }
    }
    let first_near_top = headings
        .first()
        .map(|(idx, _, _)| *idx <= 1)
        .unwrap_or(false);
    if headings.len() < 2 && !first_near_top {
        return None;
    }
    if headings.is_empty() {
        return None;
    }
    let boundaries: Vec<&(usize, i64, String)> = headings.iter().collect();
    Some(build_heading_sections(
        lines,
        text,
        &boundaries,
        "txt_heading",
        0.9,
    ))
}

pub(super) fn split_txt_blocks(lines: &[Line], text: &str) -> Vec<RawSection> {
    let total = text.chars().count();
    let mut blocks: Vec<(usize, usize, i64, i64)> = Vec::new();
    let mut block_start: Option<usize> = None;
    let mut blank_run = 0usize;

    for (idx, line) in lines.iter().enumerate() {
        if line.text.trim().is_empty() {
            blank_run += 1;
            if blank_run >= 2 {
                if let Some(start_idx) = block_start.take() {
                    let end_idx = idx - blank_run + 1;
                    blocks.push((
                        start_idx,
                        end_idx,
                        lines[start_idx].line_no,
                        lines[end_idx.saturating_sub(1)].line_no,
                    ));
                }
            }
        } else {
            blank_run = 0;
            if block_start.is_none() {
                block_start = Some(idx);
            }
        }
    }
    if let Some(start_idx) = block_start {
        blocks.push((
            start_idx,
            lines.len(),
            lines[start_idx].line_no,
            lines[lines.len() - 1].line_no,
        ));
    }
    if blocks.is_empty() {
        blocks.push((0, lines.len(), 1, lines.len() as i64));
    }

    // 合并短 block，避免一句一段；过长 block 按行拆到目标长度。
    let mut merged: Vec<(usize, usize, i64, i64)> = Vec::new();
    let mut pending: Option<(usize, usize, i64, i64)> = None;
    for block in blocks {
        if let Some(cur) = pending.as_mut() {
            let cur_chars = char_span(lines, cur.0, cur.1);
            if cur_chars < MIN_SECTION_CHARS {
                cur.1 = block.1;
                cur.3 = block.3;
                continue;
            }
            merged.push(*cur);
        }
        pending = Some(block);
    }
    if let Some(cur) = pending {
        merged.push(cur);
    }

    let mut sections = Vec::new();
    for (block_start, block_end, _, _) in merged {
        for (start_idx, end_idx, start_line, end_line) in
            split_long_block(lines, block_start, block_end)
        {
            let start = lines[start_idx].start;
            let end = if end_idx < lines.len() {
                lines[end_idx].start
            } else {
                total
            };
            let title = section_title(lines, start_idx, end_idx);
            sections.push(RawSection {
                title,
                level: 0,
                start,
                end,
                start_line,
                end_line,
                split_method: "txt_blank",
                confidence: if start_idx == 0 && end_idx == lines.len() {
                    0.4
                } else {
                    0.7
                },
            });
        }
    }
    sections
}

fn split_long_block(
    lines: &[Line],
    start_idx: usize,
    end_idx: usize,
) -> Vec<(usize, usize, i64, i64)> {
    let mut out = Vec::new();
    let mut cur = start_idx;
    while cur < end_idx {
        let mut next = cur;
        let mut chars = 0usize;
        while next < end_idx {
            let line_chars = lines[next].text.chars().count() + 1;
            if chars > 0 && chars + line_chars > TARGET_SECTION_CHARS {
                break;
            }
            chars += line_chars;
            next += 1;
        }
        if next == cur {
            next = (cur + 1).min(end_idx);
        }
        out.push((
            cur,
            next,
            lines[cur].line_no,
            lines[next.saturating_sub(1)].line_no,
        ));
        cur = next;
    }
    if out.is_empty() {
        out.push((start_idx, end_idx, 1, lines.len() as i64));
    }
    out
}

fn char_span(lines: &[Line], start_idx: usize, end_idx: usize) -> usize {
    if start_idx >= lines.len() || end_idx == 0 {
        return 0;
    }
    let start = lines[start_idx].start;
    let end = if end_idx < lines.len() {
        lines[end_idx].start
    } else {
        lines[lines.len() - 1].end
    };
    end.saturating_sub(start)
}

fn section_title(lines: &[Line], start_idx: usize, end_idx: usize) -> String {
    for line in &lines[start_idx..end_idx.max(start_idx + 1).min(lines.len())] {
        let trimmed = line.text.trim();
        if !trimmed.is_empty() {
            return trimmed.chars().take(40).collect();
        }
    }
    "未命名片段".into()
}
