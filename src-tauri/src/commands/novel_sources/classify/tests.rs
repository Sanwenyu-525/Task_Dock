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

#[test]
fn colon_chapter_titles_and_dialogue_tags_still_count_as_chapter() {
    let colon_titles = "第一章：雪夜\n\n寒风卷着雪粒拍打在窗棂上，沈砚把油灯往桌角挪了挪，低声问：“门外是谁？”\n\n“是我。”门外的人咳了一声，声音被风吹得发颤。沈砚握紧刀柄，慢慢走到门边，却没有立刻开门。\n\n第二章：来客\n\n门开了，一个披着旧斗篷的老人站在雪里，肩上落满碎雪。他抬头笑了笑：“小友，借个火。”";
    let candidate = classify_text(colon_titles);
    assert_eq!(candidate.kind, "chapter", "{}", candidate.reason);

    let dialogue_tags = "第一章 雪夜\n\n他低声问：“门外是谁？”\n“是我。”老人答。\n他皱眉：“这么晚了，你来做什么？”\n老人笑了笑：“借个火。”\n他侧身让开：“进来吧。”\n老人抖了抖斗篷上的雪：“多谢小友。”";
    let candidate = classify_text(dialogue_tags);
    assert_eq!(candidate.kind, "chapter", "{}", candidate.reason);
}

#[test]
fn plain_chapter_summary_outline_is_outline_not_chapter() {
    let text = "第一卷 风起\n第一章 雪夜\n沈砚接到旧案线索，决定入城调查。\n第二章 暗河\n沈砚追查线索途中遇伏，结识证人。\n第三章 旧案\n沈砚在府衙卷宗里发现十年前的疑点。";
    let candidate = classify_text(text);
    assert_eq!(candidate.kind, "outline", "{}", candidate.reason);
}

#[test]
fn prose_worldbuilding_planning_and_bios_do_not_become_chapter() {
    let world = "青州志\n\n青州地处北方，冬季漫长，风雪能连下一个月。城中有三大家族，分别是掌管漕运的沈家、世代行医的苏家，以及守着旧城墙的顾家。\n\n三十年前，朝廷在此设下镇北司，名义上是抵御北境异族，实际上也在监视各大家族的动向。每任镇北司统领都由京城直接指派，不归地方管辖。\n\n老人们常说，青州的地底下埋着一条旧龙脉，谁要是动了城墙北角那块石碑，整座城都会遭殃。这传说真假无人知晓，但碑确实一直立在那里，字迹已经磨得看不清了。";
    let candidate = classify_text(world);
    assert_eq!(candidate.kind, "unknown", "{}", candidate.reason);

    let plan = "第一阶段先写青州篇，让沈砚在雪夜接到匿名信，引出玉佩和证人，同时交代青州城里的几股势力。前三章要把悬疑气氛拉起来，第五章安排一次反转，把证人写死，逼沈砚离开青州。\n\n第二阶段写沈砚入京，遇到苏晚，两人从互相试探到结盟，中间穿插两次追杀和一次公堂对质，把恩师的线索一点点放出来。第十八章前后揭开恩师与旧案的关系，但不要一次讲完。\n\n第三阶段写公堂对峙，洗清冤屈，但沈砚发现更大的阴谋，结尾留在城门外，为第二卷留出空间。";
    let candidate = classify_text(plan);
    assert_eq!(candidate.kind, "unknown", "{}", candidate.reason);

    let bio = "沈砚\n\n沈砚今年二十四岁，是青州府的一名捕快。他身形清瘦，左眉有一道旧疤，平日里沉默寡言，说话前总要先看对方一眼。\n\n幼年时他随父亲迁居青州，父母早亡，由师父带大。师父去世后，他一个人住在城西柳叶巷，屋里只有一床一桌和一把短刀。\n\n他的刀法不算顶尖，但胜在听风辨位，夜里有人从十步外靠近也瞒不过他。唯一的弱点是不会水，所以每逢城外河面结冰，他总是绕路走。";
    let candidate = classify_text(bio);
    assert_eq!(candidate.kind, "unknown", "{}", candidate.reason);
}

#[test]
fn keyword_heavy_xianxia_chapter_and_volume_heading_keep_chapter() {
    let xianxia = "第一卷 风起\n\n第一章 练气九层\n\n清晨的雾气还没散，林尘盘坐在青石上，体内功法缓缓运转。他的境界卡在练气九层已经三年，族中管事的资源每月只有三块下品灵石，连家族旁支都能随意克扣。\n\n“又是这样。”林尘睁开眼，吐出一口浊气。他看着掌心那道淡金色的纹路，低声说道：“难道我这一辈子，就只能停在这里？”\n\n门外忽然传来脚步声，一个青衣少年推门而入，笑道：“林尘，长老让你去祠堂。”";
    let candidate = classify_text(xianxia);
    assert_eq!(candidate.kind, "chapter", "{}", candidate.reason);
}

#[test]
fn generic_field_sheet_without_keywords_is_setting() {
    let text = "沈砚\n名字：沈砚\n年纪：二十四岁\n住址：青州城西柳叶巷\n兵器：短刀\n师承：听雪楼\n口癖：说话前先沉默片刻\n忌讳：别人碰他的刀\n软肋：不会水\n\n苏晚\n名字：苏晚\n年纪：二十一岁\n住址：青州城南药铺\n兵器：银针\n师承：苏家医馆\n口癖：爱笑\n忌讳：别人提她母亲\n软肋：怕冷";
    let candidate = classify_text(text);
    assert_eq!(candidate.kind, "setting", "{}", candidate.reason);
}

#[test]
fn section_title_matching_first_line_is_not_counted_twice() {
    let content = "第二章 来客\n\n门开了，一个披着旧斗篷的老人站在雪里，肩上落满碎雪。他抬头笑了笑：“小友，借个火。”";
    let candidate = classify_section("第二章 来客", content);
    assert_eq!(candidate.kind, "chapter", "{}", candidate.reason);
}

#[test]
fn mixed_txt_sections_split_and_classify_without_importing_setting_as_chapter() {
    let text = "第一章 雪夜\n\n寒风卷着雪粒拍打在窗棂上，沈砚把油灯往桌角挪了挪，低声问：“门外是谁？”\n\n“是我。”门外的人咳了一声，声音被风吹得发颤。沈砚握紧刀柄，慢慢走到门边，却没有立刻开门。\n\n第二章 来客\n\n门开了，一个披着旧斗篷的老人站在雪里，肩上落满碎雪。他抬头笑了笑：“小友，借个火。”\n\n人物设定\n\n姓名：沈砚\n年龄：24\n身份：青州捕快\n性格：沉默寡言，重承诺\n外貌：身形清瘦，左眉有旧疤\n能力：听风辨位，擅长短刀\n弱点：不会游泳\n背景：幼年随父迁居青州，父母早亡。\n\n势力设定\n\n世界观：大胤王朝\n组织：听雪楼、青州府\n规则：武者分九品，品级由官府核定。\n\n故事大纲\n\n主线：沈砚追查旧案，从青州一路走到京城。\n转折：证人失踪，主角被诬陷。\n高潮：公堂对峙，幕后势力浮现。\n结局：洗清冤屈，踏上京城之路。";
    let parsed = super::super::splitter::parse_source(text).unwrap();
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
    let kinds: Vec<_> = parsed
        .sections
        .iter()
        .map(|s| classify_section(&s.title, &s.content).kind)
        .collect();
    assert_eq!(
        kinds,
        vec!["chapter", "chapter", "setting", "setting", "outline"]
    );
}

#[test]
fn markdown_book_with_book_title_and_volume_keeps_chapter_and_material_sections_apart() {
    let text = "# 群生纪\n\n## 第一卷 风起\n\n### 第一章 雪夜\n\n寒风卷着雪粒拍打在窗棂上，沈砚把油灯往桌角挪了挪，低声问：“门外是谁？”\n\n“是我。”门外的人咳了一声，声音被风吹得发颤。沈砚握紧刀柄，慢慢走到门边，却没有立刻开门。\n\n### 第二章 来客\n\n门开了，一个披着旧斗篷的老人站在雪里，肩上落满碎雪。他抬头笑了笑：“小友，借个火。”\n\n## 人物设定\n\n姓名：沈砚\n年龄：24\n身份：青州捕快\n性格：沉默寡言，重承诺\n外貌：身形清瘦，左眉有旧疤\n能力：听风辨位，擅长短刀\n弱点：不会游泳\n背景：幼年随父迁居青州，父母早亡。\n\n## 故事大纲\n\n主线：沈砚追查旧案，从青州一路走到京城。\n开篇：雪夜来客带来半枚玉佩 → 沈砚决定入城。\n第一卷：青州风雪\n第1章 雪夜：沈砚接到旧案线索。\n第2章 暗河：追查线索遇伏，结识证人。\n转折：证人失踪，主角被诬陷。\n高潮：公堂对峙，幕后势力浮现。\n结局：洗清冤屈，踏上京城之路。";
    let parsed = super::super::splitter::parse_source(text).unwrap();
    let pairs: Vec<_> = parsed
        .sections
        .iter()
        .map(|s| {
            (
                s.title.as_str(),
                classify_section(&s.title, &s.content).kind,
            )
        })
        .collect();
    assert_eq!(
        pairs,
        vec![
            ("第一章 雪夜", "chapter"),
            ("第二章 来客", "chapter"),
            ("人物设定", "setting"),
            ("故事大纲", "outline")
        ]
    );
}
