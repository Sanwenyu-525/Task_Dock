//! 外部资料的本地候选分类：只看正文内容结构，不看文件名或所在目录。
//!
//! 输出只是「疑似资料类型」+ 理由，供导入前默认勾选与人工改判使用：
//! - 正文（chapter）：章节标题、叙事长段、对话与叙事标点占比较高；
//! - 设定（setting）：人物/世界观属性关键词、字段与条目化内容密集，对话少；
//! - 大纲（outline）：大纲/情节点关键词、场景节拍与摘要式章节行密集；
//! - 其他（other）：明显条目化/表格化，但缺少正文、设定或大纲特征；
//! - unknown：特征不足或互相接近，不自动勾选。
//!
//! 规则是确定性的轻量启发式，不读取文件名、不调用外部模型；误判由人工在
//! 文件/分节级别改判，并持久化到本机来源表。

use std::collections::HashSet;
use std::sync::LazyLock;

use regex::Regex;

use super::splitter::TXT_HEADING;

const UNKNOWN: &str = "unknown";

pub const MATERIAL_KIND_UNKNOWN: &str = UNKNOWN;

const SETTING_WORDS: &[&str] = &[
    "人物", "角色", "性格", "外貌", "年龄", "身份", "背景", "能力", "技能", "关系", "势力",
    "组织", "门派", "家族", "世界观", "设定", "简介", "等级", "境界", "装备", "道具", "地点",
    "地图", "规则", "特点", "弱点", "爱好", "生日", "身高", "职业", "阵营", "历史", "种族",
    "血脉", "功法", "资源", "货币", "禁忌", "风俗", "地理", "气候", "政治", "经济", "宗教",
    "魔法", "体系", "属性", "词条", "档案", "外貌特征", "人物关系", "组织架构",
];

const OUTLINE_WORDS: &[&str] = &[
    "大纲", "细纲", "粗纲", "梗概", "提要", "主线", "支线", "情节", "剧情", "故事线", "伏笔",
    "悬念", "转折", "高潮", "开端", "结局", "分卷", "第一幕", "第二幕", "第三幕", "章节规划",
    "细目", "规划", "目标", "冲突", "钩子", "爽点", "节奏", "起承转合", "情节点", "场景",
    "镜头", "事件", "时间线", "人物弧光", "弧光", "成长", "动机", "主题", "卖点", "受众",
    "一句话简介", "剧情梗概", "故事大纲",
];

static MD_HEADING: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$").unwrap());
static LIST_LINE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^\s*(?:[-*+•·]\s+|\d+\s*[\.、\)）]\s*|[一二三四五六七八九十百]+\s*[、\.]\s*|（[一二三四五六七八九十百\d]+）)").unwrap()
});

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MaterialCandidate {
    pub kind: &'static str,
    pub reason: String,
}

impl MaterialCandidate {
    fn unknown(reason: impl Into<String>) -> Self {
        Self {
            kind: UNKNOWN,
            reason: reason.into(),
        }
    }
}

#[derive(Debug, Default)]
struct Signals {
    chars: usize,
    non_empty_lines: usize,
    prose_lines: usize,
    prose_chars: usize,
    long_lines: usize,
    list_lines: usize,
    key_value_lines: usize,
    arrow_lines: usize,
    table_lines: usize,
    dialogue_lines: usize,
    dialogue_chars: usize,
    narrative_punct: usize,
    chapter_headings: usize,
    md_headings: usize,
    chapter_summary_headings: usize,
    setting_hits: Vec<&'static str>,
    outline_hits: Vec<&'static str>,
}

fn heading_title(line: &str) -> Option<&str> {
    MD_HEADING
        .captures(line)
        .and_then(|caps| caps.get(2))
        .map(|m| m.as_str().trim())
}

fn is_chapter_heading(line: &str) -> bool {
    let title = heading_title(line).unwrap_or(line.trim());
    TXT_HEADING.is_match(title)
}

fn is_list_line(line: &str) -> bool {
    LIST_LINE.is_match(line)
}

fn is_key_value_line(line: &str) -> bool {
    let trimmed = line.trim();
    let Some(pos) = trimmed.find(['：', ':']) else {
        return false;
    };
    let key = trimmed[..pos].trim();
    let rest = trimmed[pos..].trim_start_matches(['：', ':']).trim();
    !key.is_empty()
        && !rest.is_empty()
        && key.chars().count() <= 18
        && !key.contains(['。', '！', '？', '，'])
}

fn scan_signals(text: &str) -> Signals {
    let mut signals = Signals::default();
    signals.chars = text.chars().count();
    let mut setting_seen: HashSet<&'static str> = HashSet::new();
    let mut outline_seen: HashSet<&'static str> = HashSet::new();
    for word in SETTING_WORDS {
        if text.contains(word) && setting_seen.insert(word) {
            signals.setting_hits.push(word);
        }
    }
    for word in OUTLINE_WORDS {
        if text.contains(word) && outline_seen.insert(word) {
            signals.outline_hits.push(word);
        }
    }
    for raw in text.lines() {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        signals.non_empty_lines += 1;
        let chars = trimmed.chars().count();
        let md_title = heading_title(trimmed);
        let chapter = is_chapter_heading(trimmed);
        let list = is_list_line(trimmed);
        let key_value = is_key_value_line(trimmed);
        let arrow = trimmed.contains('→') || trimmed.contains("->");
        let table = trimmed.matches('|').count() >= 2;
        if md_title.is_some() {
            signals.md_headings += 1;
        }
        if chapter {
            signals.chapter_headings += 1;
            let body = md_title.unwrap_or(trimmed);
            if body.contains(['：', ':']) && body.chars().count() <= 60 {
                signals.chapter_summary_headings += 1;
            }
        }
        if list {
            signals.list_lines += 1;
        }
        if key_value {
            signals.key_value_lines += 1;
        }
        if arrow {
            signals.arrow_lines += 1;
        }
        if table {
            signals.table_lines += 1;
        }
        let structured = chapter || md_title.is_some() || list || key_value || arrow || table;
        if !structured {
            signals.prose_lines += 1;
            signals.prose_chars += chars;
            if chars >= 24 {
                signals.long_lines += 1;
            }
        }
        let quote_count = trimmed
            .chars()
            .filter(|c| matches!(c, '“' | '”' | '「' | '」' | '『' | '』'))
            .count();
        let straight_quotes = trimmed.chars().filter(|c| *c == '"').count();
        if quote_count >= 2 || straight_quotes >= 2 {
            signals.dialogue_lines += 1;
            signals.dialogue_chars += quote_count + straight_quotes;
        }
        signals.narrative_punct += trimmed
            .chars()
            .filter(|c| matches!(c, '。' | '！' | '？' | '!' | '?' | '…'))
            .count();
    }
    signals
}

fn ratio(part: usize, total: usize) -> f64 {
    if total == 0 {
        0.0
    } else {
        part as f64 / total as f64
    }
}

fn short_list(items: &[&str]) -> String {
    items.iter().take(3).copied().collect::<Vec<_>>().join("、")
}

/// 对完整文件内容或单节内容（标题 + 正文）做候选分类。
pub fn classify_text(text: &str) -> MaterialCandidate {
    let s = scan_signals(text);
    if s.chars < 30 || s.non_empty_lines == 0 {
        return MaterialCandidate::unknown("内容过短，暂不判断资料类型");
    }
    let prose_ratio = ratio(s.prose_lines, s.non_empty_lines);
    let long_ratio = ratio(s.long_lines, s.prose_lines.max(1));
    let dialogue_ratio = ratio(s.dialogue_lines, s.non_empty_lines);
    let dialogue_char_ratio = ratio(s.dialogue_chars, s.chars);
    let narrative_density = ratio(s.narrative_punct * 100, s.chars);
    let avg_prose = ratio(s.prose_chars, s.prose_lines.max(1));
    let structured_ratio = ratio(
        s.list_lines + s.key_value_lines + s.arrow_lines + s.table_lines,
        s.non_empty_lines,
    );
    let summary_headings = s.chapter_summary_headings.min(s.chapter_headings);
    let narrative_headings = s.chapter_headings - summary_headings;

    // 正文：章节标题 + 叙事段落长度 + 对话/叙事标点。
    let mut chapter = 0.0;
    if narrative_headings >= 2 {
        chapter += 2.6;
        if narrative_headings >= 4 {
            chapter += 0.7;
        }
    } else if narrative_headings == 1 {
        chapter += 0.8;
    }
    if dialogue_ratio >= 0.04 {
        chapter += 1.5;
    } else if dialogue_ratio > 0.0 {
        chapter += 0.7;
    }
    if dialogue_char_ratio >= 0.025 {
        chapter += 0.8;
    }
    if narrative_density >= 1.2 {
        chapter += 1.2;
    } else if narrative_density >= 0.5 {
        chapter += 0.5;
    }
    if long_ratio >= 0.30 {
        chapter += 1.0;
    } else if long_ratio >= 0.15 {
        chapter += 0.4;
    }
    if avg_prose >= 18.0 {
        chapter += 0.7;
    }
    if prose_ratio >= 0.65 {
        chapter += 0.8;
    } else if prose_ratio < 0.35 {
        chapter -= 1.0;
    }
    if summary_headings > 0 {
        chapter -= 0.9;
    }
    if s.setting_hits.len() >= 4 || s.outline_hits.len() >= 3 {
        chapter -= 0.8;
    }

    // 设定：属性/世界观关键词 + 字段/条目化 + 低对话。
    let mut setting = (s.setting_hits.len() as f64 * 0.8).min(3.2);
    let kv_ratio = ratio(s.key_value_lines, s.non_empty_lines);
    let list_ratio = ratio(s.list_lines, s.non_empty_lines);
    if kv_ratio >= 0.25 {
        setting += 1.2;
    } else if kv_ratio >= 0.1 {
        setting += 0.6;
    }
    if list_ratio >= 0.25 {
        setting += 0.9;
    } else if list_ratio >= 0.1 {
        setting += 0.4;
    }
    if prose_ratio < 0.45 {
        setting += 0.6;
    }
    if dialogue_ratio < 0.02 {
        setting += 0.5;
    } else if dialogue_ratio > 0.08 {
        setting -= 1.0;
    }
    if narrative_density > 2.0 {
        setting -= 0.8;
    }
    if s.chapter_headings >= 2 && summary_headings == 0 {
        setting -= 1.5;
    }

    // 大纲：剧情/节拍关键词 + 场景摘要行 + 短条目化 + 低对话。
    let mut outline = (s.outline_hits.len() as f64 * 0.8).min(3.2);
    if summary_headings > 0 {
        outline += 1.2;
    }
    if s.arrow_lines > 0 {
        outline += 0.8;
    }
    if ratio(s.list_lines, s.non_empty_lines) >= 0.2 {
        outline += 0.5;
    }
    if prose_ratio < 0.55 {
        outline += 0.6;
    }
    if dialogue_ratio < 0.02 {
        outline += 0.4;
    } else if dialogue_ratio > 0.08 {
        outline -= 1.0;
    }
    if narrative_headings >= 2 {
        outline -= 0.8;
    }

    // 其他：明显表格/条目化，但没有正文、设定或大纲关键词。
    let mut other = 0.0;
    if s.table_lines > 0 && ratio(s.table_lines, s.non_empty_lines) >= 0.15 {
        other += 1.5;
    }
    if (list_ratio + kv_ratio) >= 0.4 && s.setting_hits.is_empty() && s.outline_hits.is_empty() {
        other += 1.8;
    }
    if structured_ratio >= 0.5 && prose_ratio < 0.25 && s.dialogue_lines == 0 {
        other += 0.8;
    }

    let scores = [
        ("chapter", chapter),
        ("setting", setting),
        ("outline", outline),
        ("other", other),
    ];
    let mut ranked = scores;
    ranked.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    let (top_kind, top_score) = ranked[0];
    let second_score = ranked[1].1;
    if top_score < 2.2 {
        return MaterialCandidate::unknown("内容特征不足，无法判断资料类型");
    }
    if top_score - second_score < 0.45 {
        return MaterialCandidate::unknown("多类资料特征接近，暂不确定");
    }
    let reason = match top_kind {
        "chapter" => {
            if narrative_headings >= 2 {
                format!(
                    "识别到 {narrative_headings} 个章节标题，叙事段落与对话特征较明显"
                )
            } else if s.dialogue_lines > 0 {
                "叙事长段与对话占比较高，未见明显设定或大纲特征".into()
            } else {
                "叙事长段与标点较密集，未见明显设定或大纲特征".into()
            }
        }
        "setting" => {
            if !s.setting_hits.is_empty() {
                format!(
                    "设定类关键词较多（{}），字段/条目化内容较多且对话少",
                    short_list(&s.setting_hits)
                )
            } else {
                "字段与条目化内容密集，对话少，接近设定资料".into()
            }
        }
        "outline" => {
            if !s.outline_hits.is_empty() {
                format!(
                    "大纲/情节关键词较多（{}），短条目与摘要式内容多",
                    short_list(&s.outline_hits)
                )
            } else {
                "场景节拍与短条目密集，正文叙事特征少".into()
            }
        }
        _ => "表格或条目化明显，但缺少正文、设定或大纲特征".into(),
    };
    MaterialCandidate {
        kind: top_kind,
        reason,
    }
}

/// 分节分类：标题参与信号计算（例如「人物设定」标题），但不读取文件路径。
pub fn classify_section(title: &str, content: &str) -> MaterialCandidate {
    let mut combined = String::with_capacity(title.len() + content.len() + 2);
    combined.push_str(title.trim());
    combined.push('\n');
    combined.push_str(content);
    classify_text(&combined)
}

#[cfg(test)]
mod tests;