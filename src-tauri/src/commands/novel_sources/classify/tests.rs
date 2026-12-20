use super::*;

#[test]
fn narrative_chapters_are_chapter_candidates() {
    let text = "第一章 雪夜\n\n寒风卷着雪粒拍打在窗棂上，沈砚把油灯往桌角挪了挪，低声问：“门外是谁？”\n\n“是我。”门外的人咳了一声，声音被风吹得发颤。沈砚握紧刀柄，慢慢走到门边，却没有立刻开门。\n\n第二章 来客\n\n门开了，一个披着旧斗篷的老人站在雪里，肩上落满碎雪。他抬头笑了笑：“小友，借个火。”";
    let candidate = classify_text(text);
    assert_eq!(candidate.kind, "chapter", "{}", candidate.reason);
    assert!(candidate.reason.contains("章节标题"));
}

#[test]
fn setting_sheets_are_setting_candidates_without_filename() {
    let text = "人物设定\n\n姓名：沈砚\n年龄：24\n身份：青州捕快\n性格：沉默寡言，重承诺\n外貌：身形清瘦，左眉有旧疤\n能力：听风辨位，擅长短刀\n弱点：不会游泳\n背景：幼年随父迁居青州，父母早亡。\n\n势力设定\n世界观：大胤王朝\n组织：听雪楼、青州府\n规则：武者分九品，品级由官府核定。";
    let candidate = classify_text(text);
    assert_eq!(candidate.kind, "setting", "{}", candidate.reason);
    assert!(candidate.reason.contains("设定类关键词"));
}

#[test]
fn outlines_are_outline_candidates() {
    let text = "《群生纪》故事大纲\n主线：沈砚追查旧案，从青州一路走到京城。\n开篇：雪夜来客带来半枚玉佩 → 沈砚决定入城。\n第一卷：青州风雪\n第1章 雪夜：沈砚接到旧案线索。\n第2章 暗河：追查线索遇伏，结识证人。\n转折：证人失踪，主角被诬陷。\n高潮：公堂对峙，幕后势力浮现。\n结局：洗清冤屈，踏上京城之路。";
    let candidate = classify_text(text);
    assert_eq!(candidate.kind, "outline", "{}", candidate.reason);
}

#[test]
fn short_or_ambiguous_text_stays_unknown() {
    let candidate = classify_text("今天要把这三件事记下来，回头再看。");
    assert_eq!(candidate.kind, "unknown", "{}", candidate.reason);
}

#[test]
fn section_classification_uses_title_and_content() {
    let chapter = classify_section("第一章 雪夜", "寒风卷着雪粒拍打在窗棂上，沈砚低声问：“门外是谁？”“是我。”门外的人咳了一声，声音被风吹得发颤。沈砚握紧刀柄，慢慢走到门边。");
    assert_eq!(chapter.kind, "chapter", "{}", chapter.reason);
    let setting = classify_section("人物设定", "姓名：沈砚\n年龄：24\n身份：青州捕快\n性格：沉默寡言，重承诺\n能力：听风辨位，擅长短刀\n弱点：不会游泳");
    assert_eq!(setting.kind, "setting", "{}", setting.reason);
}

#[test]
fn pure_tables_or_bullets_without_keywords_are_other() {
    let text = "项目一 | 数值 | 备注\n项目二 | 12 | 无\n项目三 | 8 | 无\n- 条目甲\n- 条目乙\n- 条目丙\n- 条目丁\n- 条目戊\n- 条目己";
    let candidate = classify_text(text);
    assert_eq!(candidate.kind, "other", "{}", candidate.reason);
}