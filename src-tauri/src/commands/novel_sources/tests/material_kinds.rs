use super::*;

const MIXED: &str = "# 第一章 雪夜\n\n\
寒风卷着雪粒拍打在窗棂上，沈砚把油灯往桌角挪了挪，低声问：“门外是谁？”\n\n\
“是我。”门外的人咳了一声，声音被风吹得发颤。沈砚握紧刀柄，慢慢走到门边，却没有立刻开门。\n\n\
# 第二章 来客\n\n\
门开了，一个披着旧斗篷的老人站在雪里，肩上落满碎雪。他抬头笑了笑：“小友，借个火。”\n\n\
# 人物设定\n\n\
姓名：沈砚\n年龄：24\n身份：青州捕快\n性格：沉默寡言，重承诺\n外貌：身形清瘦，左眉有旧疤\n能力：听风辨位，擅长短刀\n弱点：不会游泳\n世界观：大胤王朝\n";

const SETTING_ONLY: &str = "人物设定\n\n\
姓名：沈砚\n年龄：24\n身份：青州捕快\n性格：沉默寡言，重承诺\n外貌：身形清瘦，左眉有旧疤\n能力：听风辨位\n弱点：不会游泳\n";

fn list_with_kind(
    db: &Db,
    project_id: &str,
    kind: Option<&str>,
) -> NovelSourceFileList {
    files::list_files_kind_impl(db, project_id, None, None, kind, None, None, None).unwrap()
}

#[test]
fn scan_stores_candidates_and_manual_kind_survives_reclassification() {
    let db = memdb();
    let project = novel_project(&db);
    let dir = TempDir::new();
    // 文件名故意与资料类型无关：候选只看内容。
    dir.write("A笔记.md", MIXED.as_bytes());
    let root = add_root(&db, &project, dir.path());
    run_scan(&db, &project, &root, "full");

    let listed = list_with_kind(&db, &project, None);
    let file = &listed.items[0];
    assert_eq!(file.candidate_kind, "chapter", "{}", file.candidate_reason);
    assert!(!file.candidate_reason.is_empty());
    assert_eq!(file.material_kind, "chapter");
    assert_eq!(file.material_source, "auto");
    assert_eq!(file.manual_kind, None);

    let manual = material_kind::set_file_kind_impl(&db, &project, &file.id, Some("setting")).unwrap();
    assert_eq!(manual.manual_kind.as_deref(), Some("setting"));
    assert_eq!(manual.material_kind, "setting");
    assert_eq!(manual.material_source, "manual");
    assert_eq!(manual.candidate_kind, "chapter");

    // 手动类型生效时按生效类型筛选；恢复自动后回到内容候选。
    let setting = list_with_kind(&db, &project, Some("setting"));
    assert_eq!(setting.total, 1);
    assert_eq!(list_with_kind(&db, &project, Some("chapter")).total, 0);
    assert!(material_kind::set_file_kind_impl(&db, &project, &file.id, Some("unknown")).is_err());
    let restored = material_kind::set_file_kind_impl(&db, &project, &file.id, None).unwrap();
    assert_eq!(restored.material_kind, "chapter");
    assert_eq!(restored.material_source, "auto");

    // 旧行没有候选（NULL）时，增量扫描即使文件未变化也会重读补齐；手动改判保留。
    material_kind::set_file_kind_impl(&db, &project, &file.id, Some("outline")).unwrap();
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE novel_source_files SET candidate_kind = NULL, candidate_reason = '' WHERE id = ?1",
            params![file.id],
        )?;
        Ok(())
    })
    .unwrap();
    let scan = run_scan(&db, &project, &root, "incremental");
    assert_eq!(scan.status, "succeeded");
    let after = &list_with_kind(&db, &project, None).items[0];
    assert_eq!(after.candidate_kind, "chapter", "{}", after.candidate_reason);
    assert_eq!(after.manual_kind.as_deref(), Some("outline"));
    assert_eq!(after.material_kind, "outline");
    assert_eq!(after.material_source, "manual");
}

#[test]
fn list_kind_filter_uses_effective_kind_and_unknown_is_visible() {
    let db = memdb();
    let project = novel_project(&db);
    let dir = TempDir::new();
    dir.write("甲.md", MIXED.as_bytes());
    dir.write("乙.md", SETTING_ONLY.as_bytes());
    dir.write("丙.txt", "随笔。".as_bytes());
    let root = add_root(&db, &project, dir.path());
    run_scan(&db, &project, &root, "full");

    let all = list_with_kind(&db, &project, None);
    assert_eq!(all.total, 3);
    let chapter = list_with_kind(&db, &project, Some("chapter"));
    assert_eq!(chapter.total, 1);
    assert_eq!(chapter.items[0].relative_path, "甲.md");
    let setting = list_with_kind(&db, &project, Some("setting"));
    assert_eq!(setting.total, 1);
    assert_eq!(setting.items[0].relative_path, "乙.md");
    let unknown = list_with_kind(&db, &project, Some("unknown"));
    assert_eq!(unknown.total, 1);
    assert_eq!(unknown.items[0].relative_path, "丙.txt");
    assert!(files::list_files_kind_impl(
        &db,
        &project,
        None,
        None,
        Some("bad-kind"),
        None,
        None,
        None
    )
    .is_err());
}

#[test]
fn preview_classifies_sections_and_keeps_manual_overrides_across_repreview() {
    let db = memdb();
    let project = novel_project(&db);
    let dir = TempDir::new();
    dir.write("正文.md", MIXED.as_bytes());
    let root = add_root(&db, &project, dir.path());
    run_scan(&db, &project, &root, "full");
    let file_id = first_file_id(&db, &project);

    let first = files::preview_file_impl(&db, &project, &file_id).unwrap();
    assert_eq!(first.file.candidate_kind, "chapter", "{}", first.file.candidate_reason);
    assert_eq!(first.sections.len(), 3);
    let kinds: Vec<&str> = first
        .sections
        .iter()
        .map(|section| section.material_kind.as_str())
        .collect();
    assert_eq!(kinds, vec!["chapter", "chapter", "setting"]);
    assert!(first.sections.iter().all(|section| !section.candidate_reason.is_empty()));
    let setting_key = first.sections[2].key.clone();

    let default_before =
        material_kind::default_chapter_sections_impl(&db, &project, &[file_id.clone()]).unwrap();
    assert_eq!(default_before[0].total, 3);
    assert_eq!(
        default_before[0].keys,
        first.sections[..2]
            .iter()
            .map(|section| section.key.clone())
            .collect::<Vec<_>>()
    );

    let changed = material_kind::set_section_kind_impl(
        &db,
        &project,
        &file_id,
        &setting_key,
        Some("chapter"),
    )
    .unwrap();
    assert_eq!(changed.material_kind, "chapter");
    assert_eq!(changed.material_source, "manual");
    let default_after =
        material_kind::default_chapter_sections_impl(&db, &project, &[file_id.clone()]).unwrap();
    assert_eq!(default_after[0].keys.len(), 3);

    // 重新预览会重建分节行，但仍按 section_key 保留手动改判，候选跟随内容更新。
    let second = files::preview_file_impl(&db, &project, &file_id).unwrap();
    let setting = second
        .sections
        .iter()
        .find(|section| section.key == setting_key)
        .unwrap();
    assert_eq!(setting.manual_kind.as_deref(), Some("chapter"));
    assert_eq!(setting.material_kind, "chapter");
    assert_eq!(setting.material_source, "manual");
    assert_eq!(setting.candidate_kind, "setting");

    let restored =
        material_kind::set_section_kind_impl(&db, &project, &file_id, &setting_key, None).unwrap();
    assert_eq!(restored.manual_kind, None);
    assert_eq!(restored.material_kind, "setting");
    assert_eq!(restored.material_source, "auto");
    assert!(material_kind::set_section_kind_impl(
        &db,
        &project,
        &file_id,
        "missing",
        Some("chapter")
    )
    .is_err());
    assert!(material_kind::set_section_kind_impl(
        &db,
        &project,
        &file_id,
        &setting_key,
        Some("unknown")
    )
    .is_err());

    // 手动把整份文件标为正文时，分节跟随文件级手动类型。
    material_kind::set_file_kind_impl(&db, &project, &file_id, Some("chapter")).unwrap();
    let third = files::preview_file_impl(&db, &project, &file_id).unwrap();
    assert!(third
        .sections
        .iter()
        .all(|section| section.material_kind == "chapter" && section.material_source == "manual"));
    let default_manual_file =
        material_kind::default_chapter_sections_impl(&db, &project, &[file_id.clone()]).unwrap();
    assert_eq!(default_manual_file[0].keys.len(), 3);
}

#[test]
fn archived_project_keeps_kind_reads_but_rejects_manual_edits() {
    let db = memdb();
    let project = novel_project(&db);
    let dir = TempDir::new();
    dir.write("正文.md", MIXED.as_bytes());
    let root = add_root(&db, &project, dir.path());
    run_scan(&db, &project, &root, "full");
    let file_id = first_file_id(&db, &project);
    let preview_dto = files::preview_file_impl(&db, &project, &file_id).unwrap();
    let setting_key = preview_dto.sections[2].key.clone();
    material_kind::set_section_kind_impl(&db, &project, &file_id, &setting_key, Some("outline"))
        .unwrap();

    workspace_project_set_status_impl(&db, &project, "archived".into()).unwrap();
    let read = files::preview_file_impl(&db, &project, &file_id).unwrap();
    assert_eq!(read.sections[2].manual_kind.as_deref(), Some("outline"));
    assert_eq!(read.sections[2].material_kind, "outline");
    let error =
        material_kind::set_file_kind_impl(&db, &project, &file_id, Some("chapter")).unwrap_err();
    assert!(error.to_string().contains("归档"));
    let error = material_kind::set_section_kind_impl(
        &db,
        &project,
        &file_id,
        &setting_key,
        Some("chapter"),
    )
    .unwrap_err();
    assert!(error.to_string().contains("归档"));
}