use super::*;

#[test]
fn markdown_splits_at_top_level_headings() {
    let text = "前言段落\n\n# 第一章\n正文一\n\n## 小节\n更多\n\n# 第二章\n正文二";
    let parsed = parse_source(text).unwrap();
    assert_eq!(parsed.sections.len(), 3);
    assert_eq!(parsed.sections[0].title, "前言");
    assert_eq!(parsed.sections[1].title, "第一章");
    assert_eq!(parsed.sections[2].title, "第二章");
    assert_eq!(parsed.sections[1].level, 1);
}

#[test]
fn txt_chapter_headings_are_detected() {
    let text = "第一章 雪夜\n\n沈砚推门。\n\n第二章 来客\n\n苏晚抬头。";
    let parsed = parse_source(text).unwrap();
    assert_eq!(parsed.sections.len(), 2);
    assert_eq!(parsed.split_method, "txt_heading");
    assert_eq!(parsed.sections[0].start_scalar, 0);
    assert_eq!(parsed.sections[1].start_line, 5);
}

#[test]
fn txt_blank_blocks_merge_short_paragraphs() {
    let text = "第一段。\n\n第二段。\n\n第三段。";
    let parsed = parse_source(text).unwrap();
    assert_eq!(parsed.sections.len(), 1);
    assert_eq!(parsed.split_method, "txt_blank");
}

#[test]
fn section_offsets_are_scalar_and_utf16_consistent() {
    let text = "😀😀第一章\n沈砚";
    let parsed = parse_source(text).unwrap();
    assert_eq!(parsed.sections[0].start_scalar, 0);
    assert_eq!(parsed.sections[0].end_scalar, text.chars().count());
    assert_eq!(parsed.sections[0].content, text);
}

#[test]
fn markdown_skips_book_title_and_splits_sibling_material_sections() {
    let text = "# 群生纪\n\n## 第一卷 风起\n\n### 第一章 雪夜\n\n正文一\n\n### 第二章 来客\n\n正文二\n\n## 人物设定\n\n姓名：沈砚\n\n## 故事大纲\n\n主线：追查旧案。";
    let parsed = parse_source(text).unwrap();
    let titles: Vec<_> = parsed.sections.iter().map(|s| s.title.as_str()).collect();
    assert_eq!(
        titles,
        vec!["第一章 雪夜", "第二章 来客", "人物设定", "故事大纲"]
    );
    assert_eq!(parsed.sections[0].level, 3);
    assert_eq!(parsed.sections[2].level, 2);
    assert!(parsed
        .sections
        .iter()
        .all(|s| s.split_method == "markdown_heading"));
}

#[test]
fn markdown_skips_single_volume_wrapper_to_reach_chapters() {
    let text =
        "# 群生纪\n\n## 第一卷 风起\n\n### 第一章 雪夜\n\n正文一\n\n### 第二章 来客\n\n正文二";
    let parsed = parse_source(text).unwrap();
    let titles: Vec<_> = parsed.sections.iter().map(|s| s.title.as_str()).collect();
    assert_eq!(titles, vec!["第一章 雪夜", "第二章 来客"]);
}

#[test]
fn markdown_top_level_chapter_keeps_its_subheadings_in_one_section() {
    let text = "# 第一章 雪夜\n\n正文一\n\n## 场景一\n\n一\n\n## 场景二\n\n二";
    let parsed = parse_source(text).unwrap();
    assert_eq!(parsed.sections.len(), 1);
    assert_eq!(parsed.sections[0].title, "第一章 雪夜");
}

#[test]
fn txt_mixed_chapters_and_material_headings_split_separately() {
    let text = "第一章 雪夜\n\n正文一\n\n第二章 来客\n\n正文二\n\n人物设定\n\n姓名：沈砚\n\n势力设定\n\n世界观：大胤王朝\n\n故事大纲\n\n主线：追查旧案。";
    let parsed = parse_source(text).unwrap();
    assert_eq!(parsed.split_method, "txt_heading");
    let titles: Vec<_> = parsed.sections.iter().map(|s| s.title.as_str()).collect();
    assert_eq!(
        titles,
        vec![
            "第一章 雪夜",
            "第二章 来客",
            "人物设定",
            "势力设定",
            "故事大纲"
        ]
    );
}

#[test]
fn txt_decorated_material_headings_are_recognized_without_splitting_prose() {
    let text =
        "【人物设定】\n\n姓名：沈砚\n\n=== 故事大纲 ===\n\n主线：追查旧案。\n\n他谈了自己的规划。";
    let parsed = parse_source(text).unwrap();
    let titles: Vec<_> = parsed.sections.iter().map(|s| s.title.as_str()).collect();
    assert_eq!(titles, vec!["【人物设定】", "=== 故事大纲 ==="]);
}
